import { describe, expect, it } from 'vitest';
import {
  MIDDLE_C,
  PIANO_HIGHEST_NOTE,
  PIANO_LOWEST_NOTE,
  clampToPiano,
  isBlackKey,
  isOnPiano,
  isSamePitchClass,
  noteName,
  octaveOf,
  parseNoteName,
  pitchClassName,
  pitchClassOf,
  semitonesBetween,
  toMidiNote,
  transposeIntoRange,
} from './pitch';

describe('pitch anchors', () => {
  it('places middle C at MIDI 60 / C4', () => {
    expect(MIDDLE_C).toBe(60);
    expect(noteName(60, 'sharp')).toBe('C4');
    expect(octaveOf(60)).toBe(4);
  });

  it('spans an 88-key piano from A0 to C8', () => {
    expect(noteName(PIANO_LOWEST_NOTE, 'sharp')).toBe('A0');
    expect(noteName(PIANO_HIGHEST_NOTE, 'sharp')).toBe('C8');
    expect(PIANO_HIGHEST_NOTE - PIANO_LOWEST_NOTE + 1).toBe(88);
  });
});

describe('pitchClassOf', () => {
  it('is octave-agnostic', () => {
    expect(pitchClassOf(60)).toBe(0);
    expect(pitchClassOf(72)).toBe(0);
    expect(pitchClassOf(61)).toBe(1);
  });

  it('handles negative input without producing a negative class', () => {
    expect(pitchClassOf(-1)).toBe(11);
    expect(pitchClassOf(-12)).toBe(0);
  });
});

describe('spelling', () => {
  it('names black notes per the requested spelling', () => {
    expect(pitchClassName(10, 'flat')).toBe('Bb');
    expect(pitchClassName(10, 'sharp')).toBe('A#');
    expect(pitchClassName(6, 'flat')).toBe('Gb');
    expect(pitchClassName(6, 'sharp')).toBe('F#');
  });

  it('never uses the Polish H convention: B is B-natural, Bb is B-flat', () => {
    // Guards the single most dangerous naming bug in this codebase.
    expect(pitchClassName(11, 'sharp')).toBe('B');
    expect(pitchClassName(11, 'flat')).toBe('B');
    expect(pitchClassName(10, 'flat')).toBe('Bb');

    for (let pc = 0; pc < 12; pc += 1) {
      expect(pitchClassName(pc, 'sharp')).not.toContain('H');
      expect(pitchClassName(pc, 'flat')).not.toContain('H');
    }
  });

  it('leaves white notes unaffected by spelling', () => {
    for (const pc of [0, 2, 4, 5, 7, 9, 11]) {
      expect(pitchClassName(pc, 'sharp')).toBe(pitchClassName(pc, 'flat'));
    }
  });
});

describe('isBlackKey', () => {
  it('identifies the five black notes of each octave', () => {
    expect([61, 63, 66, 68, 70].every(isBlackKey)).toBe(true);
    expect([60, 62, 64, 65, 67, 69, 71].some(isBlackKey)).toBe(false);
  });

  it('counts 36 black keys on an 88-key piano', () => {
    let count = 0;
    for (let n = PIANO_LOWEST_NOTE; n <= PIANO_HIGHEST_NOTE; n += 1) {
      if (isBlackKey(n)) count += 1;
    }
    expect(count).toBe(36);
  });
});

describe('parseNoteName', () => {
  it('round-trips names produced by noteName', () => {
    for (let n = PIANO_LOWEST_NOTE; n <= PIANO_HIGHEST_NOTE; n += 1) {
      expect(parseNoteName(noteName(n, 'sharp'))).toBe(n);
      expect(parseNoteName(noteName(n, 'flat'))).toBe(n);
    }
  });

  it('treats enharmonic spellings as the same note', () => {
    expect(parseNoteName('A#4')).toBe(parseNoteName('Bb4'));
    expect(parseNoteName('F#3')).toBe(parseNoteName('Gb3'));
  });

  it('defaults to octave 4 when none is given', () => {
    expect(parseNoteName('C')).toBe(60);
    expect(parseNoteName('Eb')).toBe(63);
  });

  it('accepts unicode accidentals and lowercase letters', () => {
    expect(parseNoteName('e♭4')).toBe(63);
    expect(parseNoteName('f♯4')).toBe(66);
  });

  it('handles notes that cross an octave boundary', () => {
    expect(parseNoteName('Cb4')).toBe(59);
    expect(parseNoteName('B#3')).toBe(60);
  });

  it('rejects the Polish H rather than guessing', () => {
    expect(parseNoteName('H4')).toBeNull();
    expect(parseNoteName('h')).toBeNull();
  });

  it('rejects malformed input and out-of-range results', () => {
    expect(parseNoteName('')).toBeNull();
    expect(parseNoteName('X4')).toBeNull();
    expect(parseNoteName('C99')).toBeNull();
    expect(parseNoteName('C-99')).toBeNull();
  });
});

describe('helpers', () => {
  it('builds notes from letter, accidental and octave', () => {
    expect(toMidiNote('C', 0, 4)).toBe(60);
    expect(toMidiNote('B', -1, 4)).toBe(70);
    expect(toMidiNote('A', 1, 0)).toBe(22);
  });

  it('compares pitch classes across octaves', () => {
    expect(isSamePitchClass(60, 72)).toBe(true);
    expect(isSamePitchClass(60, 61)).toBe(false);
  });

  it('reports signed distance', () => {
    expect(semitonesBetween(60, 67)).toBe(7);
    expect(semitonesBetween(67, 60)).toBe(-7);
  });

  it('clamps into the piano range', () => {
    expect(clampToPiano(0)).toBe(PIANO_LOWEST_NOTE);
    expect(clampToPiano(127)).toBe(PIANO_HIGHEST_NOTE);
    expect(clampToPiano(60)).toBe(60);
    expect(isOnPiano(20)).toBe(false);
    expect(isOnPiano(21)).toBe(true);
  });

  it('transposes by octaves into a target range', () => {
    expect(transposeIntoRange(24, 60, 72)).toBe(60);
    expect(transposeIntoRange(96, 60, 72)).toBe(72);
    expect(transposeIntoRange(65, 60, 72)).toBe(65);
  });

  it('preserves pitch class when transposing into range', () => {
    for (const note of [21, 37, 60, 84, 108]) {
      const moved = transposeIntoRange(note, 60, 71);
      expect(pitchClassOf(moved)).toBe(pitchClassOf(note));
      expect(moved).toBeGreaterThanOrEqual(60);
      expect(moved).toBeLessThanOrEqual(71);
    }
  });

  it('rejects an inverted range', () => {
    expect(() => transposeIntoRange(60, 72, 60)).toThrow();
  });
});
