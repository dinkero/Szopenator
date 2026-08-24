/**
 * Polyphonic timelines, and the back-compat invariant that makes them safe.
 *
 * The design call being pinned here is that **a chord is N expected notes in one
 * onset group, not one expected note carrying N pitches.** `index` is the key
 * used by the lane's resolved map, `HitResult.noteIndex`, `LiveHit.noteIndex`
 * and the live scorer's slot array; changing its cardinality would have touched
 * all of them plus every test asserting on them, for no gain, because the
 * matcher genuinely does resolve each chord tone as a separate expectation. The
 * only thing that was missing was the *simultaneity fact*, so it was added
 * beside `index`.
 *
 * Which makes the monophonic invariant the load-bearing test in this file: for
 * every existing timeline, `groupIndex === index`, `groupSize === 1`, and there
 * is exactly one group per note. That is what lets grouped evenness reduce
 * exactly to the ungrouped measure, and therefore what keeps every stored
 * personal best and mastery star valid.
 */

import { describe, expect, it } from 'vitest';
import {
  buildChordTimeline,
  buildTimeline,
  difficultyLadder,
  scaleExercise,
  subdivisionForBeats,
  type NoteTimeline,
} from './timeline';
import { buildChunkTimeline } from './chunkTimeline';
import { chunkSegments } from '../fingering/chunks';
import { buildChord } from '../theory/chord';
import { fourCMajorTriads, iiVIinC } from '../testing/chordFixtures';

/** Asserts the properties every monophonic timeline must keep. */
function expectMonophonic(timeline: NoteTimeline): void {
  expect(timeline.isPolyphonic).toBe(false);
  expect(timeline.groups.length).toBe(timeline.notes.length);

  for (const note of timeline.notes) {
    expect(note.groupIndex).toBe(note.index);
    expect(note.groupSize).toBe(1);
  }

  for (const group of timeline.groups) {
    expect(group.noteIndices.length).toBe(1);
    expect(group.notes.length).toBe(1);
    expect(group.noteIndices[0]).toBe(group.groupIndex);
  }
}

describe('monophonic back-compat', () => {
  it('gives every scale note its own group', () => {
    expectMonophonic(
      buildTimeline(
        scaleExercise({ startNote: 60, hand: 'right', bpm: 90, subdivision: 'eighth' })
      )
    );
  });

  it('holds across every rung of the difficulty ladder', () => {
    // The invariant has to survive tempo and subdivision, because those are the
    // two axes the whole curriculum moves along.
    for (const { subdivision, bpm } of difficultyLadder()) {
      expectMonophonic(
        buildTimeline(scaleExercise({ startNote: 60, hand: 'right', bpm, subdivision }))
      );
    }
  });

  it('holds for a looped chunk drill', () => {
    const segment = chunkSegments({ startNote: 60, hand: 'right' })[0];
    expect(segment).toBeDefined();
    if (segment === undefined) return;

    const chunk = buildChunkTimeline(segment, { bpm: 80, subdivision: 'quarter', repeats: 3 });
    expectMonophonic(chunk.timeline);
  });

  it('holds for a descending three-octave run', () => {
    expectMonophonic(
      buildTimeline(
        scaleExercise({
          startNote: 60,
          hand: 'left',
          bpm: 120,
          subdivision: 'sixteenth',
          octaves: 3,
          direction: 'down',
        })
      )
    );
  });

  it('holds with no count-off at all', () => {
    // Zero is legal and a practice loop uses it: `buildTimeline` rejects only
    // negative and non-integer values.
    const timeline = buildTimeline(
      scaleExercise({ startNote: 60, hand: 'right', bpm: 80, subdivision: 'quarter', countOffBeats: 0 })
    );
    expect(timeline.firstNoteMs).toBe(0);
    expectMonophonic(timeline);
  });
});

describe('buildChordTimeline', () => {
  it('gives every chord tone its own index but one shared group', () => {
    const { timeline } = buildChordTimeline({
      chords: fourCMajorTriads(),
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    // Four triads: twelve separately-matched expectations in four onsets.
    expect(timeline.notes.length).toBe(12);
    expect(timeline.groups.length).toBe(4);
    expect(timeline.isPolyphonic).toBe(true);

    // Indices stay dense and 0-based, which is what the lane's map relies on.
    expect(timeline.notes.map((n) => n.index)).toEqual([...Array(12).keys()]);

    for (const note of timeline.notes) {
      expect(note.groupSize).toBe(3);
    }
    for (const group of timeline.groups) {
      expect(group.noteIndices.length).toBe(3);
    }
  });

  it('lands every note of a chord on exactly one onset', () => {
    const { timeline } = buildChordTimeline({
      chords: fourCMajorTriads(),
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    for (const group of timeline.groups) {
      const onsets = new Set(group.noteIndices.map((i) => timeline.notes[i]?.timeMs));
      // Exactly one distinct onset per group. This is the fact the whole
      // grouped-evenness measure is built on, and float drift would break it
      // silently, so it is asserted rather than assumed.
      expect(onsets.size).toBe(1);
    }
  });

  it('spaces chords by the beat, not by the note', () => {
    const { timeline } = buildChordTimeline({
      chords: fourCMajorTriads(),
      bpm: 60,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    // At 60 bpm a beat is exactly 1000 ms. A chord's own notes contribute no
    // gap, so `msPerNote` is the gap between *chords*.
    expect(timeline.msPerNote).toBe(1000);
    expect(timeline.groups.map((g) => g.timeMs)).toEqual([0, 1000, 2000, 3000]);
    expect(timeline.totalMs).toBe(4000);
  });

  it('places the first chord after the count-off', () => {
    const { timeline } = buildChordTimeline({
      chords: fourCMajorTriads(),
      bpm: 60,
      beatsPerChord: 1,
      countOffBeats: 4,
    });

    expect(timeline.firstNoteMs).toBe(4000);
    expect(timeline.countOff.length).toBe(4);
    expect(timeline.countOff[0]?.isDownbeat).toBe(true);
    expect(timeline.groups[0]?.timeMs).toBe(4000);
  });

  it('carries the chord symbols alongside, in group order', () => {
    const chords = iiVIinC();
    const { timeline, symbols } = buildChordTimeline({
      chords,
      bpm: 80,
      beatsPerChord: 2,
      countOffBeats: 0,
    });

    // Flats, and international note names throughout: Bb is B-flat, and H never
    // appears.
    expect(symbols).toEqual(['Dm7', 'G7', 'Cmaj7']);
    expect(symbols.length).toBe(timeline.groups.length);
    expect(symbols.join(' ')).not.toMatch(/\bH\b/);
  });

  it('never prescribes a finger for a chord', () => {
    // The fingering tables cover major scales. Inventing plausible-looking
    // numbers for a voicing would be exactly the overclaim the app forbids.
    const { timeline } = buildChordTimeline({
      chords: iiVIinC(),
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    expect(timeline.notes.every((n) => n.finger === null)).toBe(true);
    expect(timeline.notes.every((n) => !n.isCrossing)).toBe(true);
  });

  it('sorts each chord ascending by pitch', () => {
    const chord = buildChord(60, { quality: 'major7', inversion: 0, spelling: 'flat' });
    const { timeline } = buildChordTimeline({
      chords: [{ notes: [...chord.notes].reverse(), symbol: chord.symbol }],
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    const notes = timeline.groups[0]?.notes ?? [];
    expect([...notes]).toEqual([...notes].sort((a, b) => a - b));
  });

  it('treats a single-note "chord" as monophonic', () => {
    // A progression of single notes is not polyphonic, and saying it were would
    // route it into the grouped evenness path for no reason.
    const { timeline } = buildChordTimeline({
      chords: [
        { notes: [60], symbol: 'C' },
        { notes: [62], symbol: 'D' },
      ],
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    expectMonophonic(timeline);
  });

  it('keeps a slash bass at the bottom of the voicing', () => {
    const chord = buildChord(60, { quality: 'major', inversion: 0, bass: 2, spelling: 'flat' });
    const { timeline, symbols } = buildChordTimeline({
      chords: [{ notes: chord.notes, symbol: chord.symbol }],
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    expect(symbols[0]).toBe('C/D');
    const notes = timeline.groups[0]?.notes ?? [];
    expect(notes.length).toBe(4);
    // The D sounds below the C major triad, which is the whole content of the
    // symbol.
    expect((notes[0] ?? 0) % 12).toBe(2);
    expect(notes[0]).toBeLessThan(notes[1] ?? 0);
  });

  it('rejects input it cannot lay out honestly', () => {
    expect(() =>
      buildChordTimeline({ chords: [], bpm: 80, beatsPerChord: 1, countOffBeats: 0 })
    ).toThrow(/no chords/);

    expect(() =>
      buildChordTimeline({
        chords: [{ notes: [], symbol: 'C' }],
        bpm: 80,
        beatsPerChord: 1,
        countOffBeats: 0,
      })
    ).toThrow(/no notes/);

    expect(() =>
      buildChordTimeline({
        chords: fourCMajorTriads(),
        bpm: 80,
        beatsPerChord: 0,
        countOffBeats: 0,
      })
    ).toThrow(/beatsPerChord/);

    expect(() =>
      buildChordTimeline({
        chords: fourCMajorTriads(),
        bpm: 80,
        beatsPerChord: 1,
        countOffBeats: -1,
      })
    ).toThrow(/countOffBeats/);

    expect(() =>
      buildChordTimeline({
        chords: fourCMajorTriads(),
        bpm: 80,
        beatsPerChord: 1,
        countOffBeats: 1.5,
      })
    ).toThrow(/countOffBeats/);
  });
});

describe('subdivisionForBeats', () => {
  it('round-trips the ladder durations', () => {
    expect(subdivisionForBeats(4)).toBe('whole');
    expect(subdivisionForBeats(1)).toBe('quarter');
    expect(subdivisionForBeats(0.25)).toBe('sixteenth');
  });

  it('returns null rather than inventing one for an unrepresentable duration', () => {
    // A three-beat chord has no ladder subdivision. Returning a plausible-looking
    // answer would put `spec.subdivision` and `msPerNote` out of step, and the
    // spec is read by screens.
    expect(subdivisionForBeats(3)).toBeNull();
  });
});
