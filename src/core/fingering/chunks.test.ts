import { describe, expect, it } from 'vitest';
import { keyContext } from '../theory/scale';
import { pitchClassOf } from '../theory/pitch';
import {
  chunkDegrees,
  chunkFingers,
  chunkForDegree,
  chunkNotes,
  chunkPitchClasses,
  chunkSegments,
  describeChunk,
  hasCrossing,
  loopChunk,
} from './chunks';
import {
  crossingIndicesForRun,
  crossingKind,
  majorScaleFingering,
  majorScaleFingeringUpDown,
  type Hand,
} from './fingering';
import { scaleNotes, scaleNotesUpDown } from '../theory/scale';

const ALL_TONICS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const HANDS: Hand[] = ['right', 'left'];

describe('crossingIndicesForRun', () => {
  it('agrees with crossingIndices on a purely ascending run', () => {
    // The direction-aware detector must not disagree with the original on the
    // case the original was written for, or the two would describe different
    // crossings for the same scale.
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        for (const octaves of [1, 2, 3]) {
          const notes = scaleNotes(60 + tonic, 'major', octaves);
          const fingers = majorScaleFingering(tonic, hand, octaves);
          const ascendingOnly: number[] = [];
          for (let i = 1; i < fingers.length; i += 1) {
            const crossed = hand === 'right' ? fingers[i]! < fingers[i - 1]! : fingers[i]! > fingers[i - 1]!;
            if (crossed) ascendingOnly.push(i);
          }
          expect(crossingIndicesForRun(notes, fingers, hand)).toEqual(ascendingOnly);
        }
      }
    }
  });

  it('finds the crossings on the way back down as well as up', () => {
    // C major RH up-and-down: 1 2 3 1 2 3 4 5 | 4 3 2 1 3 2 1.
    // Ascending it crosses at index 3; descending, finger 3 crosses over the
    // thumb, which the ascending-only detector cannot see.
    const notes = scaleNotesUpDown(60, 'major', 1);
    const fingers = majorScaleFingeringUpDown(0, 'right', 1);
    const crossings = crossingIndicesForRun(notes, fingers, 'right');

    expect(crossings).toContain(3);
    expect(crossings.length).toBeGreaterThan(1);
    // Every crossing still involves the thumb, in either direction.
    for (const i of crossings) {
      expect(fingers[i] === 1 || fingers[i - 1] === 1).toBe(true);
    }
  });

  it('classifies the descending right-hand crossing as a finger going over', () => {
    const notes = scaleNotesUpDown(60, 'major', 1);
    const fingers = majorScaleFingeringUpDown(0, 'right', 1);
    const crossings = crossingIndicesForRun(notes, fingers, 'right');

    const ascending = crossings.filter((i) => notes[i]! > notes[i - 1]!);
    const descending = crossings.filter((i) => notes[i]! < notes[i - 1]!);

    expect(ascending.length).toBeGreaterThan(0);
    expect(descending.length).toBeGreaterThan(0);
    // Right hand: thumb under on the way up, finger over on the way down.
    for (const i of ascending) {
      expect(crossingKind(fingers[i - 1]!, fingers[i]!)).toBe('thumbUnder');
    }
    for (const i of descending) {
      expect(crossingKind(fingers[i - 1]!, fingers[i]!)).toBe('fingerOver');
    }
  });

  it('refuses to classify a pair with no thumb on either side', () => {
    // 2 -> 4 is not a scale crossing. Reporting it as a finger-over would put a
    // move in front of the player that the fingering never prescribed.
    expect(() => crossingKind(2, 4)).toThrow();
    expect(crossingKind(3, 1)).toBe('thumbUnder');
    expect(crossingKind(1, 3)).toBe('fingerOver');
  });

  it('finds one crossing per direction per octave for white-key scales', () => {
    for (const tonic of [0, 2, 4, 5, 7, 9, 11]) {
      for (const hand of HANDS) {
        const notes = scaleNotesUpDown(60 + tonic, 'major', 1);
        const fingers = majorScaleFingeringUpDown(tonic, hand, 1);
        expect(crossingIndicesForRun(notes, fingers, hand)).toHaveLength(2);
      }
    }
  });

  it('ignores a repeated pitch, which has no direction', () => {
    // The apex of an up-and-down run is not repeated, but a caller could build
    // a run that repeats a note; that step is not a crossing either way.
    expect(crossingIndicesForRun([60, 60], [1, 2], 'right')).toEqual([]);
  });

  it('rejects notes and fingers of different lengths', () => {
    expect(() => crossingIndicesForRun([60, 62], [1], 'right')).toThrow();
  });

  it('handles trivial input', () => {
    expect(crossingIndicesForRun([], [], 'right')).toEqual([]);
    expect(crossingIndicesForRun([60], [1], 'right')).toEqual([]);
  });
});

describe('chunkSegments — shape', () => {
  it('puts the crossing inside the chunk, with context either side', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right' });
    expect(chunk).toBeDefined();

    // C major RH crosses thumb-under to F, the 4th degree. Two notes of lead-in
    // and two of follow-through gives D E F G A: the crossing on F with the
    // approach and the follow-through around it.
    expect(chunkNotes(chunk!)).toEqual([62, 64, 65, 67, 69]);
    expect(chunkFingers(chunk!)).toEqual([2, 3, 1, 2, 3]);
    expect(chunk!.crossingIndex).toBe(2);
    expect(chunk!.notes[chunk!.crossingIndex]!.note).toBe(65);
  });

  it('flags exactly one note as the crossing', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        for (const chunk of chunkSegments({ startNote: 60 + tonic, hand, octaves: 2 })) {
          expect(chunk.notes.filter((n) => n.isCrossing)).toHaveLength(1);
          expect(chunk.notes[chunk.crossingIndex]!.isCrossing).toBe(true);
        }
      }
    }
  });

  it('reports the fingers either side of the crossing', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        for (const chunk of chunkSegments({ startNote: 60 + tonic, hand, octaves: 2 })) {
          const landed = chunk.notes[chunk.crossingIndex]!;
          expect(landed.finger).toBe(chunk.toFinger);
          expect(landed.note).toBe(chunk.toNote);
          // Every crossing involves the thumb, prescribed on one side or other.
          expect(chunk.toFinger === 1 || chunk.fromFinger === 1).toBe(true);
        }
      }
    }
  });

  it('honours a requested amount of context', () => {
    const [chunk] = chunkSegments({
      startNote: 60,
      hand: 'right',
      leadInNotes: 1,
      followThroughNotes: 1,
    });
    // E F G: one note in, the crossing, one note out.
    expect(chunkNotes(chunk!)).toEqual([64, 65, 67]);
    expect(chunk!.crossingIndex).toBe(1);
  });

  it('produces the bare crossing pair when no context is asked for', () => {
    const [chunk] = chunkSegments({
      startNote: 60,
      hand: 'right',
      leadInNotes: 0,
      followThroughNotes: 0,
    });
    // The note before the crossing is always kept: the crossing is a
    // *transition*, and one note alone cannot express it.
    expect(chunkNotes(chunk!)).toEqual([64, 65]);
    expect(chunk!.crossingIndex).toBe(1);
  });

  it('clamps context to the run rather than inventing notes', () => {
    const chunks = chunkSegments({
      startNote: 60,
      hand: 'right',
      leadInNotes: 10,
      followThroughNotes: 10,
    });
    const notes = chunkNotes(chunks[0]!);
    const scale = scaleNotes(60, 'major', 1);
    // Nothing outside the scale run may appear, at either end.
    for (const note of notes) expect(scale).toContain(note);
    expect(notes[0]).toBe(60);
    expect(notes.at(-1)).toBe(72);
  });

  it('rejects a negative or fractional context count', () => {
    expect(() => chunkSegments({ startNote: 60, hand: 'right', leadInNotes: -1 })).toThrow();
    expect(() =>
      chunkSegments({ startNote: 60, hand: 'right', followThroughNotes: 1.5 })
    ).toThrow();
  });

  it('rejects a non-positive or fractional octave count', () => {
    expect(() => chunkSegments({ startNote: 60, hand: 'right', octaves: 0 })).toThrow();
    expect(() => chunkSegments({ startNote: 60, hand: 'right', octaves: 2.5 })).toThrow();
  });
});

describe('chunkSegments — every key and hand', () => {
  it('finds a chunk for every crossing the fingering prescribes', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const notes = scaleNotes(60 + tonic, 'major', 2);
        const fingers = majorScaleFingering(tonic, hand, 2);
        const expected = crossingIndicesForRun(notes, fingers, hand);
        expect(chunkSegments({ startNote: 60 + tonic, hand, octaves: 2 })).toHaveLength(
          expected.length
        );
      }
    }
  });

  it('crosses on one degree per octave in white-key scales, two in black-key scales', () => {
    for (const hand of HANDS) {
      for (const tonic of [0, 2, 4, 5, 7, 9, 11]) {
        expect(chunkDegrees({ startNote: 60 + tonic, hand })).toHaveLength(1);
      }
      for (const tonic of [1, 3, 6, 8, 10]) {
        expect(chunkDegrees({ startNote: 60 + tonic, hand })).toHaveLength(2);
      }
    }
  });

  it('crosses at different degrees for the two hands', () => {
    // C major: the right thumb comes under on the 4th, the left crosses over on
    // the 6th. A chunk drill that used one set of degrees for both hands would
    // isolate the wrong note for the left hand.
    expect(chunkDegrees({ startNote: 60, hand: 'right' })).toEqual([4]);
    expect(chunkDegrees({ startNote: 60, hand: 'left' })).toEqual([6]);
  });

  it('never prescribes the thumb on a black key at a crossing', () => {
    const blackClasses = [1, 3, 6, 8, 10];
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        for (const chunk of chunkSegments({ startNote: 60 + tonic, hand, octaves: 2 })) {
          for (const { note, finger } of chunk.notes) {
            if (finger === 1) expect(blackClasses).not.toContain(pitchClassOf(note));
          }
        }
      }
    }
  });

  it('keeps every chunk note inside the scale it was cut from', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const scale = new Set(scaleNotes(60 + tonic, 'major', 2));
        for (const chunk of chunkSegments({ startNote: 60 + tonic, hand, octaves: 2 })) {
          for (const { note } of chunk.notes) expect(scale.has(note)).toBe(true);
        }
      }
    }
  });

  it('reports the degree the crossing lands on, consistently with the notes', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        for (const chunk of chunkSegments({ startNote: 60 + tonic, hand, octaves: 2 })) {
          const degrees = [0, 2, 4, 5, 7, 9, 11];
          const interval = pitchClassOf(chunk.toNote - tonic);
          expect(chunk.degree).toBe(degrees.indexOf(interval) + 1);
        }
      }
    }
  });
});

describe('chunkSegments — direction', () => {
  it('runs the chunk downward when asked', () => {
    const chunks = chunkSegments({ startNote: 60, hand: 'right', direction: 'down' });
    expect(chunks.length).toBeGreaterThan(0);

    for (const chunk of chunks) {
      const notes = chunkNotes(chunk);
      // Strictly descending, so the crossing really is practised the other way.
      for (let i = 1; i < notes.length; i += 1) {
        expect(notes[i]!).toBeLessThan(notes[i - 1]!);
      }
      expect(chunk.direction).toBe('down');
    }
  });

  it('classifies the descending right-hand crossing as a finger over the thumb', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right', direction: 'down' });
    expect(chunk!.kind).toBe('fingerOver');
    // Descending C major RH the thumb is on C and finger 3 crosses over to B.
    expect(chunk!.fromFinger).toBe(1);
    expect(chunk!.toFinger).not.toBe(1);
  });

  it('classifies the ascending right-hand crossing as a thumb under', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right', direction: 'up' });
    expect(chunk!.kind).toBe('thumbUnder');
    expect(chunk!.toFinger).toBe(1);
  });

  it('mirrors the hands: left hand ascends with a finger over', () => {
    const [up] = chunkSegments({ startNote: 60, hand: 'left', direction: 'up' });
    const [down] = chunkSegments({ startNote: 60, hand: 'left', direction: 'down' });
    expect(up!.kind).toBe('fingerOver');
    expect(down!.kind).toBe('thumbUnder');
  });

  it('finds crossings in both directions of an up-and-down chunk', () => {
    const chunks = chunkSegments({ startNote: 60, hand: 'right', direction: 'upDown' });
    // One thumb-under on the way up, one finger-over on the way back.
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.map((c) => c.kind)).toContain('thumbUnder');
    expect(chunks.map((c) => c.kind)).toContain('fingerOver');
  });

  it('crosses the same pair of notes in both directions, landing on the other one', () => {
    // The physical spot does not move when the run turns around, but the note
    // the crossing *lands on* does. Ascending C major RH the thumb arrives on F;
    // descending, finger 3 crosses over onto E. Same seam, opposite landing —
    // so the degree differs by direction and a drill must not assume otherwise.
    const [up] = chunkSegments({ startNote: 60, hand: 'right', direction: 'up' });
    const [down] = chunkSegments({ startNote: 60, hand: 'right', direction: 'down' });

    expect(up!.fromNote).toBe(64);
    expect(up!.toNote).toBe(65);
    expect(down!.fromNote).toBe(65);
    expect(down!.toNote).toBe(64);

    expect(up!.degree).toBe(4);
    expect(down!.degree).toBe(3);
  });
});

describe('chunkSegments — ranges with no crossing', () => {
  it('returns an empty array when the fingering never crosses', () => {
    // A five-note fingering that only ascends has no crossing to isolate. This
    // is the shape a future partial-range chunk would take, and it must be an
    // empty answer rather than a thrown error or a fabricated chunk.
    expect(crossingIndicesForRun([60, 62, 64, 65, 67], [1, 2, 3, 4, 5], 'right')).toEqual([]);
  });

  it('reports honestly whether a range contains a crossing', () => {
    expect(hasCrossing({ startNote: 60, hand: 'right' })).toBe(true);
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        // Every full major scale crosses at least once, in either hand.
        expect(hasCrossing({ startNote: 60 + tonic, hand })).toBe(true);
      }
    }
  });

  it('finds no chunk for a degree the hand does not cross on', () => {
    // C major right hand crosses on the 4th, not the 2nd.
    expect(chunkForDegree(2, { startNote: 60, hand: 'right' })).toBeNull();
    expect(chunkForDegree(4, { startNote: 60, hand: 'right' })).not.toBeNull();
  });

  it('selects the chunk for a specific degree', () => {
    const chunk = chunkForDegree(4, { startNote: 60, hand: 'right' });
    expect(chunk!.degree).toBe(4);
    expect(chunk!.toNote).toBe(65);
  });
});

describe('loopChunk', () => {
  it('repeats the chunk end to end', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right' });
    const looped = loopChunk(chunk!, 3);

    expect(looped).toHaveLength(chunk!.notes.length * 3);
    expect(looped.slice(0, chunk!.notes.length)).toEqual([...chunk!.notes]);
    expect(looped.at(-1)).toEqual(chunk!.notes.at(-1));
  });

  it('keeps the crossing flagged on every pass', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right' });
    const looped = loopChunk(chunk!, 4);
    expect(looped.filter((n) => n.isCrossing)).toHaveLength(4);
  });

  it('returns the chunk unchanged for a single repeat', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right' });
    expect(loopChunk(chunk!, 1)).toEqual([...chunk!.notes]);
  });

  it('rejects a non-positive or fractional repeat count', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right' });
    expect(() => loopChunk(chunk!, 0)).toThrow();
    expect(() => loopChunk(chunk!, -2)).toThrow();
    expect(() => loopChunk(chunk!, 2.5)).toThrow();
  });
});

describe('describeChunk', () => {
  it('names the notes in the spelling of the key', () => {
    // Eb major left hand. The names must be flats: G#/Ab spelled as a sharp here
    // would be a different key's note, and the Polish H must never appear.
    const chunk = chunkSegments({ startNote: 63, hand: 'left' })[0];
    const text = describeChunk(chunk!, keyContext(3, 'major'));
    expect(text).not.toContain('#');
    expect(text).not.toMatch(/\bH\b/);
  });

  it('spells a sharp key with sharps, not flats', () => {
    // F# major right hand. Its crossing notes are black, so the spelling shows:
    // they must read A#/B in this key, never Bb.
    const [chunk] = chunkSegments({ startNote: 66, hand: 'right' });
    const text = describeChunk(chunk!, keyContext(6, 'major'));

    expect(text).toContain('#');
    // No flat sign on a note name. Checked as a letter-plus-b pair so the plain
    // `b` in ordinary words like "thumb" does not trip the assertion.
    expect(text).not.toMatch(/[A-G]b/);
  });

  it('describes the move without claiming to observe the finger', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right' });
    const text = describeChunk(chunk!, keyContext(0, 'major'));
    expect(text).toContain('thumb under');
    expect(text).toContain('Right hand');
    // Coaching tone: no shaming vocabulary.
    expect(text.toLowerCase()).not.toContain('wrong');
  });

  it('names the left-hand finger-over move', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'left' });
    const text = describeChunk(chunk!, keyContext(0, 'major'));
    expect(text).toContain('Left hand');
    expect(text).toContain('over the thumb');
  });
});

describe('chunkPitchClasses', () => {
  it('reports each touched pitch class once, in order', () => {
    const [chunk] = chunkSegments({ startNote: 60, hand: 'right' });
    const classes = chunkPitchClasses(chunk!);
    expect(classes).toEqual([...new Set(classes)]);
    expect([...classes].sort((a, b) => a - b)).toEqual(classes);
    // D E F G A.
    expect(classes).toEqual([2, 4, 5, 7, 9]);
  });
});
