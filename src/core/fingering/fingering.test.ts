import { describe, expect, it } from 'vitest';
import { scaleNotes, scaleNotesUpDown } from '../theory/scale';
import { isBlackKey, pitchClassOf } from '../theory/pitch';
import {
  crossingDegrees,
  crossingIndices,
  fingerMajorScale,
  majorScaleFingering,
  majorScaleFingeringUpDown,
  thumbAvoidsBlackKeys,
  type Finger,
  type Hand,
} from './fingering';

const ALL_TONICS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const HANDS: Hand[] = ['right', 'left'];

describe('note and finger counts stay in step', () => {
  it('produces one finger per note of the ascending scale', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        for (const octaves of [1, 2, 3]) {
          const notes = scaleNotes(60 + tonic, 'major', octaves);
          const fingers = majorScaleFingering(tonic, hand, octaves);
          expect(fingers).toHaveLength(notes.length);
          expect(fingers).toHaveLength(7 * octaves + 1);
        }
      }
    }
  });

  it('produces one finger per note of the up-and-down run', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const notes = scaleNotesUpDown(60 + tonic, 'major', 2);
        const fingers = majorScaleFingeringUpDown(tonic, hand, 2);
        expect(fingers).toHaveLength(notes.length);
      }
    }
  });

  it('rejects a non-positive or fractional octave count', () => {
    expect(() => majorScaleFingering(0, 'right', 0)).toThrow();
    expect(() => majorScaleFingering(0, 'right', 1.5)).toThrow();
  });
});

describe('fingers are always in range', () => {
  it('only ever prescribes fingers 1-5', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        for (const finger of majorScaleFingeringUpDown(tonic, hand, 2)) {
          expect(finger).toBeGreaterThanOrEqual(1);
          expect(finger).toBeLessThanOrEqual(5);
        }
      }
    }
  });

  it('never asks one finger to play two consecutive notes', () => {
    // A repeated finger on adjacent scale notes is physically impossible to
    // play legato and would be a table typo.
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const fingers = majorScaleFingering(tonic, hand, 2);
        for (let i = 1; i < fingers.length; i += 1) {
          expect(fingers[i]).not.toBe(fingers[i - 1]);
        }
      }
    }
  });

  it('moves by one finger at a time except at a crossing', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const fingers = majorScaleFingering(tonic, hand, 2);
        const crossings = new Set(crossingIndices(fingers, hand));
        for (let i = 1; i < fingers.length; i += 1) {
          if (crossings.has(i)) continue;
          expect(Math.abs(fingers[i]! - fingers[i - 1]!)).toBe(1);
        }
      }
    }
  });
});

describe('C major reference fingerings', () => {
  it('fingers one octave of the right hand as 1 2 3 1 2 3 4 5', () => {
    expect(majorScaleFingering(0, 'right', 1)).toEqual([1, 2, 3, 1, 2, 3, 4, 5]);
  });

  it('fingers two octaves of the right hand without a stray little finger mid-scale', () => {
    const fingers = majorScaleFingering(0, 'right', 2);
    expect(fingers).toEqual([1, 2, 3, 1, 2, 3, 4, 1, 2, 3, 1, 2, 3, 4, 5]);
    expect(fingers.slice(0, -1)).not.toContain(5);
  });

  it('fingers one octave of the left hand as 5 4 3 2 1 3 2 1', () => {
    expect(majorScaleFingering(0, 'left', 1)).toEqual([5, 4, 3, 2, 1, 3, 2, 1]);
  });

  it('uses the left little finger only on the first note', () => {
    const fingers = majorScaleFingering(0, 'left', 2);
    expect(fingers[0]).toBe(5);
    expect(fingers.slice(1)).not.toContain(5);
  });
});

describe('F major right hand', () => {
  it('groups four fingers before the first crossing', () => {
    // F major is the one white-key major scale whose right hand crosses after
    // the fourth note rather than the third.
    expect(majorScaleFingering(5, 'right', 1)).toEqual([1, 2, 3, 4, 1, 2, 3, 4]);
  });

  it('crosses on the 5th degree, keeping the thumb off Bb', () => {
    expect(crossingDegrees(5, 'right')).toEqual([5]);
    expect(thumbAvoidsBlackKeys(65, 'right', 2)).toBe(true);
  });
});

describe('crossing detection', () => {
  it('finds the right-hand thumb-under points in C major', () => {
    // Ascending C major RH: 1 2 3 [1] 2 3 4 5 — the thumb passes under to F.
    const fingers = majorScaleFingering(0, 'right', 1);
    expect(crossingIndices(fingers, 'right')).toEqual([3]);
  });

  it('finds both right-hand crossings across two octaves', () => {
    const fingers = majorScaleFingering(0, 'right', 2);
    expect(crossingIndices(fingers, 'right')).toEqual([3, 7, 10]);
  });

  it('finds the left-hand finger-over point in C major', () => {
    // Ascending C major LH: 5 4 3 2 1 [3] 2 1 — finger 3 crosses over the thumb.
    const fingers = majorScaleFingering(0, 'left', 1);
    expect(crossingIndices(fingers, 'left')).toEqual([5]);
  });

  it('reports crossings on the expected degrees for white-key right hands', () => {
    // C G D A E B all share the 1-2-3 / 1-2-3-4 shape: the thumb comes under
    // on the 4th degree.
    for (const tonic of [0, 7, 2, 9, 4, 11]) {
      expect(crossingDegrees(tonic, 'right')).toEqual([4]);
    }
  });

  it('reports one crossing per octave for white-key scales', () => {
    for (const tonic of [0, 2, 4, 5, 7, 9, 11]) {
      for (const hand of HANDS) {
        expect(crossingDegrees(tonic, hand)).toHaveLength(1);
      }
    }
  });

  it('reports two crossings per octave for black-key scales', () => {
    // Db, Eb, F#, Ab and Bb place the thumb on both white notes available to
    // it, so the hand crosses twice per octave rather than once. This is a
    // property of the scales, not a quirk of the tables.
    for (const tonic of [1, 3, 6, 8, 10]) {
      for (const hand of HANDS) {
        expect(crossingDegrees(tonic, hand)).toHaveLength(2);
      }
    }
  });

  it('always crosses onto or away from the thumb', () => {
    // Every crossing in a scale fingering involves the thumb: the right hand
    // passes the thumb under, the left hand passes a finger over it.
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const fingers = majorScaleFingering(tonic, hand, 2);
        for (const index of crossingIndices(fingers, hand)) {
          const landed = fingers[index]!;
          const left = fingers[index - 1]!;
          expect(landed === 1 || left === 1).toBe(true);
        }
      }
    }
  });

  it('finds no crossings in a fingering that only ascends', () => {
    expect(crossingIndices([1, 2, 3, 4, 5], 'right')).toEqual([]);
  });

  it('handles trivial input', () => {
    expect(crossingIndices([], 'right')).toEqual([]);
    expect(crossingIndices([1], 'right')).toEqual([]);
  });
});

describe('thumb placement', () => {
  it('never places the thumb on a black key, in any key or hand', () => {
    // This is the constraint the standard fingerings exist to satisfy. If a
    // table entry is mistyped, this is the test that catches it.
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        expect(thumbAvoidsBlackKeys(60 + tonic, hand, 2)).toBe(true);
      }
    }
  });

  it('places the thumb on at least one note of every scale', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        expect(majorScaleFingering(tonic, hand, 1)).toContain(1);
      }
    }
  });

  it('starts black-key scales on a finger other than the thumb', () => {
    for (const tonic of [1, 3, 6, 8, 10]) {
      for (const hand of HANDS) {
        const first = majorScaleFingering(tonic, hand, 1)[0]!;
        expect(first).not.toBe(1);
      }
    }
  });
});

describe('fingerMajorScale', () => {
  it('pairs each scale note with its prescribed finger', () => {
    const fingered = fingerMajorScale(60, 'right', 1);
    expect(fingered.map((f) => f.note)).toEqual(scaleNotes(60, 'major', 1));
    expect(fingered.map((f) => f.finger)).toEqual([1, 2, 3, 1, 2, 3, 4, 5]);
  });

  it('flags the crossing note', () => {
    const fingered = fingerMajorScale(60, 'right', 1);
    const flagged = fingered.filter((f) => f.isCrossing);
    expect(flagged).toHaveLength(1);
    // The thumb passes under to F, the 4th degree.
    expect(flagged[0]!.note).toBe(65);
    expect(flagged[0]!.finger).toBe(1);
  });

  it('derives the fingering from the start note pitch class, not the caller', () => {
    // An F# scale started on F#4 must get F# fingering, never C fingering.
    const fingered = fingerMajorScale(66, 'right', 1);
    expect(fingered[0]!.finger).toBe(majorScaleFingering(6, 'right', 1)[0]);
    expect(fingered[0]!.finger).not.toBe(1);
  });

  it('keeps notes and fingers aligned across octaves and keys', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const start = 60 + tonic;
        const fingered = fingerMajorScale(start, hand, 2);
        expect(fingered.map((f) => f.note)).toEqual(scaleNotes(start, 'major', 2));
      }
    }
  });

  it('agrees with isBlackKey about where the thumb may land', () => {
    for (const tonic of ALL_TONICS) {
      for (const { note, finger } of fingerMajorScale(60 + tonic, 'right', 2)) {
        if (finger === 1) expect(isBlackKey(note)).toBe(false);
      }
    }
  });

  it('starts on the given tonic pitch class', () => {
    for (const tonic of ALL_TONICS) {
      const fingered = fingerMajorScale(60 + tonic, 'left', 1);
      expect(pitchClassOf(fingered[0]!.note)).toBe(tonic);
    }
  });
});

describe('descending fingering', () => {
  it('mirrors the ascending fingering', () => {
    const up = majorScaleFingering(0, 'right', 1);
    const run = majorScaleFingeringUpDown(0, 'right', 1);
    expect(run.slice(0, up.length)).toEqual(up);
    expect(run.slice(up.length)).toEqual([...up].reverse().slice(1));
  });

  it('starts and ends on the same finger', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const run = majorScaleFingeringUpDown(tonic, hand, 1);
        const fingers: Finger[] = [...run];
        expect(fingers[0]).toBe(fingers.at(-1));
      }
    }
  });
});
