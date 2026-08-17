import { describe, expect, it } from 'vitest';
import {
  SEMITONES,
  allSimpleIntervals,
  intervalBetween,
  intervalFromSemitones,
  invertInterval,
  simplifyInterval,
  transpose,
} from './interval';

describe('intervalFromSemitones', () => {
  it('names the simple intervals', () => {
    expect(intervalFromSemitones(0).shortName).toBe('P1');
    expect(intervalFromSemitones(3).shortName).toBe('m3');
    expect(intervalFromSemitones(4).shortName).toBe('M3');
    expect(intervalFromSemitones(7).shortName).toBe('P5');
    expect(intervalFromSemitones(11).shortName).toBe('M7');
    expect(intervalFromSemitones(12).shortName).toBe('P8');
  });

  it('reports 6 semitones as a tritone rather than picking a spelling', () => {
    // Augmented 4th vs diminished 5th depends on harmonic function, which this
    // signature cannot know.
    const tritone = intervalFromSemitones(6);
    expect(tritone.quality).toBe('tritone');
    expect(tritone.shortName).toBe('TT');
  });

  it('names compound intervals by adding 7 per octave', () => {
    expect(intervalFromSemitones(14).number).toBe(9); // major 9th
    expect(intervalFromSemitones(17).number).toBe(11); // perfect 11th
    expect(intervalFromSemitones(21).number).toBe(13); // major 13th
  });

  it('treats octave multiples as stacked octaves, not unisons', () => {
    expect(intervalFromSemitones(24).number).toBe(15);
    expect(intervalFromSemitones(24).quality).toBe('perfect');
  });

  it('rejects negative and fractional input', () => {
    expect(() => intervalFromSemitones(-1)).toThrow();
    expect(() => intervalFromSemitones(1.5)).toThrow();
  });
});

describe('intervalBetween', () => {
  it('ignores direction', () => {
    expect(intervalBetween(60, 67).shortName).toBe('P5');
    expect(intervalBetween(67, 60).shortName).toBe('P5');
  });

  it('measures a unison as P1', () => {
    expect(intervalBetween(60, 60).shortName).toBe('P1');
  });
});

describe('simplifyInterval', () => {
  it('reduces compound intervals into one octave', () => {
    expect(simplifyInterval(14)).toBe(2);
    expect(simplifyInterval(16)).toBe(4);
  });

  it('keeps an octave as an octave and a unison as a unison', () => {
    expect(simplifyInterval(12)).toBe(12);
    expect(simplifyInterval(24)).toBe(12);
    expect(simplifyInterval(0)).toBe(0);
  });
});

describe('invertInterval', () => {
  it('inverts thirds into sixths and vice versa', () => {
    expect(invertInterval(SEMITONES.majorThird)).toBe(SEMITONES.minorSixth);
    expect(invertInterval(SEMITONES.minorThird)).toBe(SEMITONES.majorSixth);
    expect(invertInterval(SEMITONES.perfectFifth)).toBe(SEMITONES.perfectFourth);
  });

  it('maps a unison and an octave to each other consistently', () => {
    expect(invertInterval(0)).toBe(12);
    expect(invertInterval(12)).toBe(0);
  });

  it('is its own inverse for simple intervals', () => {
    for (let s = 1; s < 12; s += 1) {
      expect(invertInterval(invertInterval(s))).toBe(s);
    }
  });

  it('keeps the tritone self-inverting', () => {
    expect(invertInterval(SEMITONES.tritone)).toBe(SEMITONES.tritone);
  });
});

describe('transpose', () => {
  it('shifts notes in both directions', () => {
    expect(transpose(60, 7)).toBe(67);
    expect(transpose(60, -12)).toBe(48);
  });
});

describe('allSimpleIntervals', () => {
  it('covers every semitone count from unison to octave', () => {
    const all = allSimpleIntervals();
    expect(all).toHaveLength(13);
    expect(all.map((i) => i.semitones)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
});
