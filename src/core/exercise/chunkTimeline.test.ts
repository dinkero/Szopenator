import { describe, expect, it } from 'vitest';
import { chunkSegments, DEFAULT_CHUNK_REPEATS } from '../fingering/chunks';
import { scoreAttempt } from '../scoring/scoring';
import type { MidiEvent } from '../scoring/events';
import {
  allChunkTimelines,
  buildChunkTimeline,
  chunkTimelineForDegree,
  crossingNoteIndices,
  repeatBoundaries,
} from './chunkTimeline';
import { msPerNote } from './timeline';

function cMajorRightChunk() {
  const [chunk] = chunkSegments({ startNote: 60, hand: 'right' });
  if (chunk === undefined) throw new Error('C major right hand must have a crossing');
  return chunk;
}

describe('buildChunkTimeline', () => {
  it('lays the loop out at one note per subdivision', () => {
    const { timeline, repeats, notesPerRepeat } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 60,
      subdivision: 'quarter',
      repeats: 3,
    });

    expect(repeats).toBe(3);
    expect(notesPerRepeat).toBe(5);
    expect(timeline.notes).toHaveLength(15);

    // One bar of count-off at 60bpm is 4000ms, then a note every 1000ms.
    expect(timeline.firstNoteMs).toBe(4000);
    expect(timeline.notes[0]!.timeMs).toBe(4000);
    expect(timeline.notes[1]!.timeMs).toBe(5000);
    expect(timeline.notes.at(-1)!.timeMs).toBe(4000 + 14 * 1000);
  });

  it('spaces every onset evenly with no gap at the loop seam', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 90,
      subdivision: 'eighth',
      repeats: 4,
    });

    const step = msPerNote(90, 'eighth');
    for (let i = 1; i < timeline.notes.length; i += 1) {
      // The seam between repeats must be the same distance as any other step,
      // or the drill would teach a hesitation before each restart.
      expect(timeline.notes[i]!.timeMs - timeline.notes[i - 1]!.timeMs).toBeCloseTo(step, 6);
    }
  });

  it('does not accumulate floating-point drift over a long loop', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 110,
      subdivision: 'sixteenth',
      repeats: 16,
    });

    const step = msPerNote(110, 'sixteenth');
    const last = timeline.notes.at(-1)!;
    expect(last.timeMs).toBeCloseTo(timeline.firstNoteMs + last.index * step, 9);
  });

  it('repeats the chunk notes verbatim, in order', () => {
    const chunk = cMajorRightChunk();
    const { timeline } = buildChunkTimeline(chunk, {
      bpm: 80,
      subdivision: 'quarter',
      repeats: 3,
    });

    const onePass = chunk.notes.map((n) => n.note);
    expect(timeline.notes.slice(0, 5).map((n) => n.note)).toEqual(onePass);
    expect(timeline.notes.slice(5, 10).map((n) => n.note)).toEqual(onePass);
    expect(timeline.notes.slice(10).map((n) => n.note)).toEqual(onePass);
  });

  it('carries the prescribed finger on every note of every repeat', () => {
    const chunk = cMajorRightChunk();
    const { timeline } = buildChunkTimeline(chunk, {
      bpm: 80,
      subdivision: 'quarter',
      repeats: 2,
    });

    const fingers = chunk.notes.map((n) => n.finger);
    expect(timeline.notes.slice(0, 5).map((n) => n.finger)).toEqual(fingers);
    expect(timeline.notes.slice(5).map((n) => n.finger)).toEqual(fingers);
    // Never null: a chunk always comes from a major scale, which is fingered.
    for (const note of timeline.notes) expect(note.finger).not.toBeNull();
  });

  it('flags the crossing once per repeat', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 80,
      subdivision: 'quarter',
      repeats: 6,
    });
    expect(timeline.notes.filter((n) => n.isCrossing)).toHaveLength(6);
  });

  it('defaults to four passes', () => {
    const { repeats, timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 80,
      subdivision: 'quarter',
    });
    expect(repeats).toBe(DEFAULT_CHUNK_REPEATS);
    expect(timeline.notes).toHaveLength(5 * DEFAULT_CHUNK_REPEATS);
  });

  it('emits one count-off click per beat', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 60,
      subdivision: 'quarter',
      countOffBeats: 4,
    });

    expect(timeline.countOff).toHaveLength(4);
    expect(timeline.countOff.map((c) => c.timeMs)).toEqual([0, 1000, 2000, 3000]);
    expect(timeline.countOff[0]!.isDownbeat).toBe(true);
    expect(timeline.countOff.slice(1).every((c) => !c.isDownbeat)).toBe(true);
  });

  it('starts the first note immediately with no count-off', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 60,
      subdivision: 'quarter',
      countOffBeats: 0,
    });
    expect(timeline.countOff).toEqual([]);
    expect(timeline.firstNoteMs).toBe(0);
    expect(timeline.notes[0]!.timeMs).toBe(0);
  });

  it('reports a total that covers the final note', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 60,
      subdivision: 'quarter',
      repeats: 2,
    });
    expect(timeline.totalMs).toBe(timeline.notes.at(-1)!.timeMs + timeline.msPerNote);
  });

  it('keeps note durations shorter than the gap to the next onset', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 100,
      subdivision: 'eighth',
    });
    for (const note of timeline.notes) {
      expect(note.durationMs).toBeLessThan(timeline.msPerNote);
      expect(note.durationMs).toBeGreaterThan(0);
    }
  });

  it('indexes notes contiguously from zero', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 80,
      subdivision: 'quarter',
      repeats: 3,
    });
    expect(timeline.notes.map((n) => n.index)).toEqual([...timeline.notes.keys()]);
  });

  it('rejects an invalid repeat or count-off count', () => {
    const chunk = cMajorRightChunk();
    const base = { bpm: 80, subdivision: 'quarter' } as const;
    expect(() => buildChunkTimeline(chunk, { ...base, repeats: 0 })).toThrow();
    expect(() => buildChunkTimeline(chunk, { ...base, repeats: 2.5 })).toThrow();
    expect(() => buildChunkTimeline(chunk, { ...base, countOffBeats: -1 })).toThrow();
    expect(() => buildChunkTimeline(chunk, { ...base, countOffBeats: 1.5 })).toThrow();
  });

  it('rejects a non-positive tempo', () => {
    expect(() =>
      buildChunkTimeline(cMajorRightChunk(), { bpm: 0, subdivision: 'quarter' })
    ).toThrow();
  });

  it('refuses to build a timeline for an empty chunk', () => {
    const empty = { ...cMajorRightChunk(), notes: [] };
    expect(() => buildChunkTimeline(empty, { bpm: 80, subdivision: 'quarter' })).toThrow();
  });

  it('reports a spec whose count-off the UI can read back', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 80,
      subdivision: 'eighth',
      countOffBeats: 2,
    });
    expect(timeline.spec.countOffBeats).toBe(2);
    expect(timeline.spec.bpm).toBe(80);
    expect(timeline.spec.subdivision).toBe('eighth');
    expect(timeline.spec.hand).toBe('right');
  });
});

describe('the chunk timeline is a first-class NoteTimeline', () => {
  it('can be scored by the ordinary scorer', () => {
    // The point of returning a plain NoteTimeline: a chunk drill is graded by
    // exactly the same code as a scale run, with the same timing windows.
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 60,
      subdivision: 'quarter',
      repeats: 2,
    });

    const events: MidiEvent[] = timeline.notes.flatMap((note) => [
      { kind: 'noteOn' as const, note: note.note, velocity: 80, time: note.timeMs },
      { kind: 'noteOff' as const, note: note.note, velocity: 0, time: note.timeMs + 200 },
    ]);

    const result = scoreAttempt(timeline, events);
    expect(result.accuracy).toBe(100);
    expect(result.grade).toBe('S');
    expect(result.expectedNoteCount).toBe(10);
  });

  it('surfaces the crossing to the scorer on every repeat', () => {
    const { timeline } = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 60,
      subdivision: 'quarter',
      repeats: 3,
    });

    const events: MidiEvent[] = timeline.notes.map((note) => ({
      kind: 'noteOn' as const,
      note: note.note,
      velocity: 80,
      time: note.timeMs,
    }));

    const result = scoreAttempt(timeline, events);
    // Three passes, three crossings the results card can report on separately.
    expect(result.hits.filter((h) => h.isCrossing)).toHaveLength(3);
  });
});

describe('repeatBoundaries', () => {
  it('marks the start of every pass after the first', () => {
    const chunk = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 80,
      subdivision: 'quarter',
      repeats: 4,
    });
    expect(repeatBoundaries(chunk)).toEqual([5, 10, 15]);
  });

  it('has no boundary for a single pass', () => {
    const chunk = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 80,
      subdivision: 'quarter',
      repeats: 1,
    });
    expect(repeatBoundaries(chunk)).toEqual([]);
  });

  it('points at a real note index', () => {
    const chunk = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 80,
      subdivision: 'quarter',
      repeats: 3,
    });
    for (const boundary of repeatBoundaries(chunk)) {
      expect(chunk.timeline.notes[boundary]).toBeDefined();
      // A pass always begins on the chunk's first note.
      expect(chunk.timeline.notes[boundary]!.note).toBe(chunk.timeline.notes[0]!.note);
    }
  });
});

describe('crossingNoteIndices', () => {
  it('finds the crossing in each pass, one subdivision apart per repeat', () => {
    const chunk = buildChunkTimeline(cMajorRightChunk(), {
      bpm: 80,
      subdivision: 'quarter',
      repeats: 3,
    });
    // Crossing sits at index 2 of a 5-note chunk.
    expect(crossingNoteIndices(chunk)).toEqual([2, 7, 12]);
  });
});

describe('chunkTimelineForDegree', () => {
  it('builds the timeline for a degree the hand crosses on', () => {
    const chunk = chunkTimelineForDegree(4, {
      startNote: 60,
      hand: 'right',
      bpm: 80,
      subdivision: 'quarter',
    });
    expect(chunk).not.toBeNull();
    expect(chunk!.segment.degree).toBe(4);
    expect(chunk!.timeline.notes.length).toBeGreaterThan(0);
  });

  it('returns null for a degree with no crossing rather than an empty drill', () => {
    const chunk = chunkTimelineForDegree(2, {
      startNote: 60,
      hand: 'right',
      bpm: 80,
      subdivision: 'quarter',
    });
    expect(chunk).toBeNull();
  });
});

describe('allChunkTimelines', () => {
  it('builds one timeline per crossing in the range', () => {
    const chunks = allChunkTimelines({
      startNote: 60,
      hand: 'right',
      octaves: 2,
      bpm: 80,
      subdivision: 'quarter',
    });
    expect(chunks).toHaveLength(
      chunkSegments({ startNote: 60, hand: 'right', octaves: 2 }).length
    );
    for (const chunk of chunks) {
      expect(chunk.timeline.notes.length).toBe(chunk.notesPerRepeat * chunk.repeats);
    }
  });

  it('covers both hands and both directions without throwing', () => {
    for (const tonic of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
      for (const hand of ['right', 'left'] as const) {
        for (const direction of ['up', 'down', 'upDown'] as const) {
          const chunks = allChunkTimelines({
            startNote: 60 + tonic,
            hand,
            direction,
            octaves: 2,
            bpm: 90,
            subdivision: 'eighth',
          });
          expect(chunks.length).toBeGreaterThan(0);
          for (const chunk of chunks) {
            expect(chunk.timeline.notes.length).toBeGreaterThan(0);
            expect(chunk.timeline.notes.filter((n) => n.isCrossing)).toHaveLength(chunk.repeats);
          }
        }
      }
    }
  });
});
