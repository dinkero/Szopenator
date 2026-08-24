/**
 * The recent-hit cap, and why it had to become group-aware.
 *
 * The lane's colour map is fed from `recentHits`, which was capped at a flat 12
 * *notes*. A four-note chord burns four slots, so only about three chord
 * positions stayed coloured — the player would watch the chord they just played
 * lose its colour while the chord before it was still lit. The cap was counting
 * the wrong thing: what the player tracks is positions in the material, and a
 * chord is one position.
 *
 * The monophonic case is the one that must not move, since it is what every
 * existing drill renders.
 */

import { describe, expect, it } from 'vitest';
import type { LiveHit } from '../core/scoring/live';
import { buildChordTimeline, buildTimeline, scaleExercise } from '../core/exercise/timeline';
import { fourCMajorTriads } from '../core/testing/chordFixtures';
import { trimToRecentOnsets } from './useDrillSession';

/** A minimal hit for a note index. Only `noteIndex` is read by the trimmer. */
function hit(noteIndex: number): LiveHit {
  return {
    noteIndex,
    note: 60 + noteIndex,
    timing: 'perfect',
    deltaMs: 0,
    velocity: 80,
    isCrossing: false,
    combo: noteIndex + 1,
  };
}

/** The note-index-to-group map the session derives from its timeline. */
function groupMap(timeline: { notes: readonly { index: number; groupIndex: number }[] }) {
  return new Map(timeline.notes.map((n) => [n.index, n.groupIndex]));
}

describe('monophonic behaviour is unchanged', () => {
  it('keeps the last twelve notes of a scale run', () => {
    const timeline = buildTimeline(
      scaleExercise({ startNote: 60, hand: 'right', bpm: 90, subdivision: 'eighth', octaves: 2 })
    );
    const hits = timeline.notes.map((n) => hit(n.index));

    const trimmed = trimToRecentOnsets(hits, groupMap(timeline));

    expect(trimmed.length).toBe(12);
    expect(trimmed.map((h) => h.noteIndex)).toEqual(
      hits.slice(-12).map((h) => h.noteIndex)
    );
  });

  it('keeps everything when fewer than twelve notes have resolved', () => {
    const timeline = buildTimeline(
      scaleExercise({ startNote: 60, hand: 'right', bpm: 90, subdivision: 'eighth' })
    );
    const hits = timeline.notes.slice(0, 5).map((n) => hit(n.index));

    expect(trimToRecentOnsets(hits, groupMap(timeline)).length).toBe(5);
  });

  it('is a no-op on an empty list', () => {
    expect(trimToRecentOnsets([], new Map())).toEqual([]);
  });
});

describe('chords no longer starve the colour map', () => {
  it('keeps twelve chord positions rather than twelve notes', () => {
    // Sixteen triads: the old flat cap would have kept four positions.
    const chords = Array.from({ length: 16 }, () => fourCMajorTriads()[0]).filter(
      (c): c is NonNullable<typeof c> => c !== undefined
    );
    const { timeline } = buildChordTimeline({
      chords,
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    const hits = timeline.notes.map((n) => hit(n.index));
    const trimmed = trimToRecentOnsets(hits, groupMap(timeline));

    const groups = new Set(trimmed.map((h) => timeline.notes[h.noteIndex]?.groupIndex));
    expect(groups.size).toBe(12);
    // Twelve triads, three notes each: every note of every kept chord survives.
    expect(trimmed.length).toBe(36);
  });

  it('never keeps part of a chord', () => {
    // A half-coloured chord is worse than an uncoloured one: it reads as three
    // notes hit and one missed.
    const chords = Array.from({ length: 20 }, () => fourCMajorTriads()[0]).filter(
      (c): c is NonNullable<typeof c> => c !== undefined
    );
    const { timeline } = buildChordTimeline({
      chords,
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    const trimmed = trimToRecentOnsets(
      timeline.notes.map((n) => hit(n.index)),
      groupMap(timeline)
    );

    const counts = new Map<number, number>();
    for (const h of trimmed) {
      const group = timeline.notes[h.noteIndex]?.groupIndex ?? -1;
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    for (const [, count] of counts) {
      expect(count).toBe(3);
    }
  });

  it('keeps the most recent positions, not the earliest', () => {
    const chords = Array.from({ length: 16 }, () => fourCMajorTriads()[0]).filter(
      (c): c is NonNullable<typeof c> => c !== undefined
    );
    const { timeline } = buildChordTimeline({
      chords,
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    const trimmed = trimToRecentOnsets(
      timeline.notes.map((n) => hit(n.index)),
      groupMap(timeline)
    );

    const groups = [...new Set(trimmed.map((h) => timeline.notes[h.noteIndex]?.groupIndex))].sort(
      (a, b) => (a ?? 0) - (b ?? 0)
    );
    expect(groups[0]).toBe(4);
    expect(groups.at(-1)).toBe(15);
  });

  it('survives hits arriving out of order within a chord', () => {
    // A rolled chord resolves bottom-up, but a player can voice a chord in any
    // order and the trimmer must not depend on it.
    const chords = Array.from({ length: 14 }, () => fourCMajorTriads()[0]).filter(
      (c): c is NonNullable<typeof c> => c !== undefined
    );
    const { timeline } = buildChordTimeline({
      chords,
      bpm: 80,
      beatsPerChord: 1,
      countOffBeats: 0,
    });

    const shuffled = timeline.groups.flatMap((g) => [...g.noteIndices].reverse()).map(hit);
    const trimmed = trimToRecentOnsets(shuffled, groupMap(timeline));

    const groups = new Set(trimmed.map((h) => timeline.notes[h.noteIndex]?.groupIndex));
    expect(groups.size).toBe(12);
  });

  it('falls back to the note index for a hit with no known group', () => {
    // Defensive: a hit whose note index is absent from the map is treated as its
    // own position rather than dropped, so an unexpected index cannot make notes
    // silently vanish from the lane.
    const hits = Array.from({ length: 15 }, (_, i) => hit(i));
    expect(trimToRecentOnsets(hits, new Map()).length).toBe(12);
  });
});
