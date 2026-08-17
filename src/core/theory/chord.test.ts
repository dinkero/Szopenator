import { describe, expect, it } from 'vitest';
import { pitchClassOf } from './pitch';
import {
  allChordQualities,
  buildChord,
  chordIntervals,
  chordLabel,
  chordPitchClasses,
  chordSymbol,
  chordToneCount,
  identifyChord,
  type ChordQuality,
} from './chord';

describe('chord construction', () => {
  it('stacks a major triad as root, major 3rd, perfect 5th', () => {
    const chord = buildChord(60, { quality: 'major', inversion: 0, spelling: 'sharp' });
    expect(chord.notes).toEqual([60, 64, 67]);
    expect(chord.symbol).toBe('C');
  });

  it('stacks a minor triad with a flattened 3rd', () => {
    const chord = buildChord(62, { quality: 'minor', inversion: 0, spelling: 'flat' });
    expect(chord.notes).toEqual([62, 65, 69]);
    expect(chord.symbol).toBe('Dm');
  });

  it('builds a dominant 7th with a flattened 7th', () => {
    const chord = buildChord(67, { quality: 'dominant7', inversion: 0, spelling: 'sharp' });
    expect(chord.notes).toEqual([67, 71, 74, 77]);
    expect(chord.symbol).toBe('G7');
  });

  it('distinguishes maj7 from dominant 7', () => {
    const maj7 = buildChord(60, { quality: 'major7', inversion: 0, spelling: 'sharp' });
    const dom7 = buildChord(60, { quality: 'dominant7', inversion: 0, spelling: 'sharp' });
    expect(maj7.notes.at(-1)! - dom7.notes.at(-1)!).toBe(1);
    expect(maj7.symbol).toBe('Cmaj7');
    expect(dom7.symbol).toBe('C7');
  });

  it('stacks a diminished 7th in equal minor thirds', () => {
    const chord = buildChord(60, { quality: 'diminished7', inversion: 0, spelling: 'flat' });
    expect(chord.notes).toEqual([60, 63, 66, 69]);
    const gaps = chord.notes.slice(1).map((n, i) => n - chord.notes[i]!);
    expect(gaps).toEqual([3, 3, 3]);
  });

  it('suspends the 3rd for sus chords', () => {
    const sus4 = buildChord(60, { quality: 'sus4', inversion: 0, spelling: 'sharp' });
    expect(sus4.notes).toEqual([60, 65, 67]);
    expect(sus4.symbol).toBe('Csus4');
  });

  it('reports interval and tone counts consistently', () => {
    for (const quality of allChordQualities()) {
      expect(chordIntervals(quality)).toHaveLength(chordToneCount(quality));
      const chord = buildChord(60, { quality, inversion: 0, spelling: 'sharp' });
      expect(chord.notes).toHaveLength(chordToneCount(quality));
    }
  });
});

describe('inversions', () => {
  it('lifts the lowest note an octave for first inversion', () => {
    const chord = buildChord(60, { quality: 'major', inversion: 1, spelling: 'sharp' });
    expect(chord.notes).toEqual([64, 67, 72]);
  });

  it('lifts two notes for second inversion', () => {
    const chord = buildChord(60, { quality: 'major', inversion: 2, spelling: 'sharp' });
    expect(chord.notes).toEqual([67, 72, 76]);
  });

  it('wraps a triad inversion back to root shape an octave up', () => {
    const chord = buildChord(60, { quality: 'major', inversion: 3, spelling: 'sharp' });
    expect(chord.notes).toEqual([72, 76, 79]);
  });

  it('preserves pitch classes under every inversion', () => {
    const root = chordPitchClasses(0, 'dominant7').sort((a, b) => a - b);
    for (const inversion of [0, 1, 2, 3]) {
      const chord = buildChord(60, { quality: 'dominant7', inversion, spelling: 'sharp' });
      const classes = [...new Set(chord.notes.map(pitchClassOf))].sort((a, b) => a - b);
      expect(classes).toEqual(root);
    }
  });

  it('keeps notes ascending after inversion', () => {
    for (const inversion of [0, 1, 2, 3]) {
      const chord = buildChord(60, { quality: 'major7', inversion, spelling: 'sharp' });
      for (let i = 1; i < chord.notes.length; i += 1) {
        expect(chord.notes[i]!).toBeGreaterThan(chord.notes[i - 1]!);
      }
    }
  });

  it('does not add a slash to the symbol for a plain inversion', () => {
    // The keyboard diagram communicates the inversion; writing C/E would
    // require the notation literacy the app deliberately avoids.
    const chord = buildChord(60, { quality: 'major', inversion: 1, spelling: 'sharp' });
    expect(chord.symbol).toBe('C');
  });
});

describe('slash bass', () => {
  it('places the bass note below the chord', () => {
    const chord = buildChord(60, { quality: 'major', inversion: 0, spelling: 'sharp', bass: 2 });
    expect(chord.symbol).toBe('C/D');
    expect(chord.notes[0]).toBeLessThan(60);
    expect(pitchClassOf(chord.notes[0]!)).toBe(2);
  });

  it('formats a seventh chord over a foreign bass', () => {
    const chord = buildChord(62, { quality: 'minor7', inversion: 0, spelling: 'flat', bass: 7 });
    expect(chord.symbol).toBe('Dm7/G');
    expect(pitchClassOf(chord.notes[0]!)).toBe(7);
  });

  it('ignores a bass note identical to the root', () => {
    const chord = buildChord(60, { quality: 'major', inversion: 0, spelling: 'sharp', bass: 0 });
    expect(chord.symbol).toBe('C');
    expect(chord.notes).toEqual([60, 64, 67]);
  });

  it('adds exactly one note for a foreign bass', () => {
    const plain = buildChord(60, { quality: 'major7', inversion: 0, spelling: 'sharp' });
    const slashed = buildChord(60, {
      quality: 'major7',
      inversion: 0,
      spelling: 'sharp',
      bass: 5,
    });
    expect(slashed.notes).toHaveLength(plain.notes.length + 1);
  });
});

describe('chord symbols', () => {
  it('uses the curriculum suffixes', () => {
    const cases: [ChordQuality, string][] = [
      ['major', 'C'],
      ['minor', 'Cm'],
      ['dominant7', 'C7'],
      ['major7', 'Cmaj7'],
      ['minor7', 'Cm7'],
      ['diminished', 'Cdim'],
      ['augmented', 'Caug'],
      ['sus4', 'Csus4'],
      ['major6', 'C6'],
      ['dominant9', 'C9'],
    ];
    for (const [quality, expected] of cases) {
      expect(chordSymbol({ root: 0, quality, inversion: 0, spelling: 'sharp' })).toBe(expected);
    }
  });

  it('respects the spelling preference for black-note roots', () => {
    expect(chordSymbol({ root: 10, quality: 'major', inversion: 0, spelling: 'flat' })).toBe('Bb');
    expect(chordSymbol({ root: 10, quality: 'major', inversion: 0, spelling: 'sharp' })).toBe('A#');
  });

  it('never emits the Polish H', () => {
    for (let root = 0; root < 12; root += 1) {
      for (const quality of allChordQualities()) {
        for (const spelling of ['sharp', 'flat'] as const) {
          expect(chordSymbol({ root, quality, inversion: 0, spelling })).not.toContain('H');
        }
      }
    }
  });

  it('produces spoken labels for ear training', () => {
    expect(chordLabel({ root: 2, quality: 'minor7', inversion: 0, spelling: 'flat' })).toBe(
      'D minor seventh'
    );
    expect(chordLabel({ root: 0, quality: 'minor7b5', inversion: 0, spelling: 'flat' })).toBe(
      'C half-diminished'
    );
  });
});

describe('identifyChord', () => {
  it('identifies a major triad regardless of octave or inversion', () => {
    for (const inversion of [0, 1, 2]) {
      const chord = buildChord(60, { quality: 'major', inversion, spelling: 'sharp' });
      const matches = identifyChord(chord.notes);
      expect(matches).toContainEqual({ root: 0, quality: 'major' });
    }
  });

  it('ignores duplicated notes', () => {
    const matches = identifyChord([60, 64, 67, 72, 76]);
    expect(matches).toContainEqual({ root: 0, quality: 'major' });
  });

  it('returns all valid readings of an ambiguous chord', () => {
    // C6 and Am7 share the same four pitch classes; neither is more correct
    // without harmonic context.
    const matches = identifyChord([60, 64, 67, 69]);
    expect(matches).toContainEqual({ root: 0, quality: 'major6' });
    expect(matches).toContainEqual({ root: 9, quality: 'minor7' });
  });

  it('finds four roots for a symmetrical diminished 7th', () => {
    const matches = identifyChord([60, 63, 66, 69]).filter((m) => m.quality === 'diminished7');
    expect(matches).toHaveLength(4);
  });

  it('returns nothing for empty input', () => {
    expect(identifyChord([])).toEqual([]);
  });

  it('returns nothing for a note set matching no supported quality', () => {
    expect(identifyChord([60, 61])).toEqual([]);
  });

  it('round-trips every quality it can build', () => {
    for (const quality of allChordQualities()) {
      const chord = buildChord(60, { quality, inversion: 0, spelling: 'sharp' });
      expect(identifyChord(chord.notes)).toContainEqual({ root: 0, quality });
    }
  });
});
