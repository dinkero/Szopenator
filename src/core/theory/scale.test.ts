import { describe, expect, it } from 'vitest';
import {
  circleOfFifths,
  isInScale,
  keyContext,
  keyLabel,
  keyName,
  majorKeySignature,
  scaleDegreeCount,
  scaleDegreeOf,
  scaleIntervals,
  scaleNoteNames,
  scaleNotes,
  scaleNotesUpDown,
  scalePitchClasses,
  spellingForKey,
} from './scale';

describe('scale intervals', () => {
  it('builds a major scale as T-T-S-T-T-T-S', () => {
    expect(scaleIntervals('major')).toEqual([0, 2, 4, 5, 7, 9, 11]);
  });

  it('flattens the 3rd, 6th and 7th for natural minor', () => {
    expect(scaleIntervals('naturalMinor')).toEqual([0, 2, 3, 5, 7, 8, 10]);
  });

  it('raises the 7th for harmonic minor, leaving a 3-semitone gap to the 6th', () => {
    const intervals = scaleIntervals('harmonicMinor');
    expect(intervals).toEqual([0, 2, 3, 5, 7, 8, 11]);
    expect(intervals[6]! - intervals[5]!).toBe(3);
  });

  it('adds the flat 5 blue note to the minor pentatonic to form the blues scale', () => {
    expect(scaleIntervals('blues')).toEqual([0, 3, 5, 6, 7, 10]);
    expect(scaleDegreeCount('blues')).toBe(6);
  });
});

describe('scaleNotes', () => {
  it('returns 8 notes for a one-octave major scale, tonic included at both ends', () => {
    const notes = scaleNotes(60, 'major', 1);
    expect(notes).toEqual([60, 62, 64, 65, 67, 69, 71, 72]);
  });

  it('returns 15 notes for two octaves', () => {
    const notes = scaleNotes(60, 'major', 2);
    expect(notes).toHaveLength(15);
    expect(notes.at(-1)).toBe(84);
  });

  it('ascends monotonically', () => {
    const notes = scaleNotes(60, 'major', 2);
    for (let i = 1; i < notes.length; i += 1) {
      expect(notes[i]!).toBeGreaterThan(notes[i - 1]!);
    }
  });

  it('rejects a non-positive or fractional octave count', () => {
    expect(() => scaleNotes(60, 'major', 0)).toThrow();
    expect(() => scaleNotes(60, 'major', 1.5)).toThrow();
  });
});

describe('scaleNotesUpDown', () => {
  it('descends without repeating the top note', () => {
    const run = scaleNotesUpDown(60, 'major', 1);
    expect(run).toEqual([60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60]);
  });

  it('starts and ends on the tonic', () => {
    const run = scaleNotesUpDown(60, 'major', 2);
    expect(run[0]).toBe(60);
    expect(run.at(-1)).toBe(60);
    expect(run).toHaveLength(29);
  });
});

describe('spellingForKey', () => {
  it('uses flats for flat keys and sharps for sharp keys', () => {
    expect(spellingForKey(5, 'major')).toBe('flat'); // F major, 1 flat
    expect(spellingForKey(10, 'major')).toBe('flat'); // Bb major
    expect(spellingForKey(3, 'major')).toBe('flat'); // Eb major
    expect(spellingForKey(7, 'major')).toBe('sharp'); // G major
    expect(spellingForKey(2, 'major')).toBe('sharp'); // D major
    expect(spellingForKey(0, 'major')).toBe('sharp'); // C major, no accidentals
  });

  it('always spells blues material with flats', () => {
    // The curriculum names the flat 3rd, 5th and 7th with flats in every key.
    for (let tonic = 0; tonic < 12; tonic += 1) {
      expect(spellingForKey(tonic, 'blues')).toBe('flat');
      expect(spellingForKey(tonic, 'minorPentatonic')).toBe('flat');
    }
  });

  it('lets minor keys inherit spelling from their relative major', () => {
    expect(spellingForKey(9, 'naturalMinor')).toBe('sharp'); // A minor -> C major
    expect(spellingForKey(4, 'naturalMinor')).toBe('sharp'); // E minor -> G major
    expect(spellingForKey(2, 'naturalMinor')).toBe('flat'); // D minor -> F major
    expect(spellingForKey(7, 'naturalMinor')).toBe('flat'); // G minor -> Bb major
  });
});

describe('key signatures', () => {
  it('matches the circle of fifths', () => {
    expect(majorKeySignature(0)).toBe(0); // C
    expect(majorKeySignature(7)).toBe(1); // G
    expect(majorKeySignature(2)).toBe(2); // D
    expect(majorKeySignature(5)).toBe(-1); // F
    expect(majorKeySignature(10)).toBe(-2); // Bb
    expect(majorKeySignature(6)).toBe(6); // F#
  });

  it('walks the full circle of fifths through all 12 keys', () => {
    const circle = circleOfFifths();
    expect(circle).toHaveLength(12);
    expect(new Set(circle).size).toBe(12);
    expect(circle.slice(0, 4)).toEqual([0, 7, 2, 9]); // C G D A
  });
});

describe('scaleNoteNames', () => {
  it('uses each letter exactly once in a major scale', () => {
    for (let tonic = 0; tonic < 12; tonic += 1) {
      const names = scaleNoteNames(keyContext(tonic, 'major'));
      const letters = names.map((n) => n.charAt(0));
      expect(new Set(letters).size).toBe(7);
    }
  });

  it('spells C major with no accidentals', () => {
    expect(scaleNoteNames(keyContext(0, 'major'))).toEqual(['C', 'D', 'E', 'F', 'G', 'A', 'B']);
  });

  it('spells A major with sharps, not enharmonic flats', () => {
    // The failure mode this guards is `A B Db D E Gb Ab`.
    expect(scaleNoteNames(keyContext(9, 'major'))).toEqual([
      'A',
      'B',
      'C#',
      'D',
      'E',
      'F#',
      'G#',
    ]);
  });

  it('spells Eb major with flats', () => {
    expect(scaleNoteNames(keyContext(3, 'major'))).toEqual([
      'Eb',
      'F',
      'G',
      'Ab',
      'Bb',
      'C',
      'D',
    ]);
  });

  it('spells F major with exactly one flat', () => {
    const names = scaleNoteNames(keyContext(5, 'major'));
    expect(names).toEqual(['F', 'G', 'A', 'Bb', 'C', 'D', 'E']);
    expect(names.filter((n) => n.includes('b'))).toHaveLength(1);
  });

  it('never emits the Polish H in any key', () => {
    for (let tonic = 0; tonic < 12; tonic += 1) {
      for (const names of [
        scaleNoteNames(keyContext(tonic, 'major')),
        scaleNoteNames(keyContext(tonic, 'naturalMinor')),
        scaleNoteNames(keyContext(tonic, 'blues')),
      ]) {
        expect(names.join(' ')).not.toContain('H');
      }
    }
  });

  it('names non-heptatonic scales from the key spelling', () => {
    const blues = scaleNoteNames(keyContext(0, 'blues'));
    expect(blues).toEqual(['C', 'Eb', 'F', 'Gb', 'G', 'Bb']);
  });

  it('agrees with the pitch classes it names', () => {
    const key = keyContext(3, 'major');
    expect(scaleNoteNames(key)).toHaveLength(scalePitchClasses(key.tonic, key.scaleType).length);
  });
});

describe('scale membership', () => {
  it('recognises in-scale notes in any octave', () => {
    const cMajor = keyContext(0, 'major');
    expect(isInScale(60, cMajor)).toBe(true);
    expect(isInScale(84, cMajor)).toBe(true);
    expect(isInScale(61, cMajor)).toBe(false);
  });

  it('reports 1-based scale degrees', () => {
    const cMajor = keyContext(0, 'major');
    expect(scaleDegreeOf(60, cMajor)).toBe(1);
    expect(scaleDegreeOf(67, cMajor)).toBe(5);
    expect(scaleDegreeOf(71, cMajor)).toBe(7);
    expect(scaleDegreeOf(61, cMajor)).toBeNull();
  });

  it('places every generated scale note in its own scale', () => {
    for (let tonic = 0; tonic < 12; tonic += 1) {
      const key = keyContext(tonic, 'major');
      for (const note of scaleNotes(60 + tonic, 'major', 2)) {
        expect(isInScale(note, key)).toBe(true);
      }
    }
  });
});

describe('labels', () => {
  it('names keys using the key spelling', () => {
    expect(keyName(keyContext(10, 'major'))).toBe('Bb');
    expect(keyName(keyContext(6, 'major'))).toBe('F#');
  });

  it('builds readable key labels', () => {
    expect(keyLabel(keyContext(0, 'major'))).toBe('C major');
    expect(keyLabel(keyContext(9, 'harmonicMinor'))).toBe('A harmonic minor');
    expect(keyLabel(keyContext(10, 'blues'))).toBe('Bb blues');
  });

  it('normalises out-of-range tonics', () => {
    expect(keyContext(12, 'major').tonic).toBe(0);
    expect(keyContext(-1, 'major').tonic).toBe(11);
  });
});
