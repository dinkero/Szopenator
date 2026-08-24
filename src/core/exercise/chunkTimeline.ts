/**
 * Timelines for chunk drills: one crossing, looped.
 *
 * `buildTimeline` in `./timeline` derives its notes from a scale shape, which is
 * exactly what a chunk drill is not — a chunk is a handful of notes carved out
 * of a scale and repeated. So the note list comes from `core/fingering/chunks`
 * and this module only lays it out in time.
 *
 * The output is a plain `NoteTimeline`, deliberately. That is the contract the
 * falling-note lane, the live scorer and `scoreAttempt` already speak, so a
 * chunk drill is scored by the same code as a scale run, with the same timing
 * windows and the same evenness measure. Nothing downstream needs to know it is
 * looking at a chunk.
 *
 * Repeats are laid end to end with no gap, so the pulse is continuous and the
 * scorer's inter-onset measure spans the seam between one pass and the next. A
 * player who hesitates before restarting the loop sees it in their evenness,
 * which is correct: that hesitation is the thing being trained out.
 *
 * Pure module: absolute millisecond offsets from the start of the attempt. The
 * caller owns the wall clock.
 */

import type { MidiNote } from '../theory/pitch';
import {
  chunkForDegree,
  chunkSegments,
  loopChunk,
  DEFAULT_CHUNK_REPEATS,
  type ChunkDirection,
  type ChunkSegment,
} from '../fingering/chunks';
import type { Hand } from '../fingering/fingering';
import {
  groupsOf,
  msPerBeat,
  msPerNote,
  type CountOffClick,
  type Direction,
  type ExerciseSpec,
  type NoteTimeline,
  type Subdivision,
  type TimelineNote,
} from './timeline';

export interface ChunkTimelineOptions {
  readonly bpm: number;
  readonly subdivision: Subdivision;
  /** How many times the chunk is looped. Defaults to four passes. */
  readonly repeats?: number;
  /** Beats of count-off before the first note. One bar of 4/4 by default. */
  readonly countOffBeats?: number;
}

/**
 * A chunk timeline, plus the chunk it was built from.
 *
 * The segment is carried alongside rather than folded into the timeline because
 * `NoteTimeline` is a fixed shape shared with scale drills, and a chunk screen
 * needs the crossing metadata — which finger, which move, which degree — that
 * does not fit in it.
 */
export interface ChunkTimeline {
  readonly timeline: NoteTimeline;
  readonly segment: ChunkSegment;
  readonly repeats: number;
  /** Notes in one pass of the loop, so a caller can mark the seams. */
  readonly notesPerRepeat: number;
}

/**
 * The `ExerciseSpec` a chunk drill reports.
 *
 * A chunk is not a scale run, but the spec is part of `NoteTimeline` and screens
 * read `countOffBeats` off it. The fields are filled with the truth about the
 * scale the chunk was taken from, so nothing reads back a lie; `octaves` is 1
 * because a chunk spans far less than an octave whatever range it was cut from.
 */
function chunkSpec(
  segment: ChunkSegment,
  startNote: MidiNote,
  hand: Hand,
  options: ChunkTimelineOptions,
  countOffBeats: number
): ExerciseSpec {
  const direction: Direction = segment.direction === 'upDown' ? 'upDown' : segment.direction;

  return {
    startNote,
    scaleType: 'major',
    hand,
    octaves: 1,
    direction,
    bpm: options.bpm,
    subdivision: options.subdivision,
    countOffBeats,
  };
}

/**
 * Lays a chunk out in time as a `NoteTimeline`.
 *
 * Onsets are computed as `firstNoteMs + index * msPerNote` rather than by
 * accumulating, so floating-point error cannot drift across a long loop — the
 * last repeat is as accurate as the first. This mirrors `buildTimeline`
 * deliberately: two modules that disagree about where beat one sits would put
 * the lane and the scorer out of step.
 */
export function buildChunkTimeline(
  segment: ChunkSegment,
  options: ChunkTimelineOptions
): ChunkTimeline {
  const repeats = options.repeats ?? DEFAULT_CHUNK_REPEATS;
  if (repeats < 1 || !Number.isInteger(repeats)) {
    throw new Error(`repeats must be a positive integer, got ${repeats}`);
  }

  const countOffBeats = options.countOffBeats ?? 4;
  if (countOffBeats < 0 || !Number.isInteger(countOffBeats)) {
    throw new Error(`countOffBeats must be a non-negative integer, got ${countOffBeats}`);
  }

  if (segment.notes.length === 0) {
    throw new Error('Cannot build a timeline for a chunk with no notes');
  }

  const beatMs = msPerBeat(options.bpm);
  const noteMs = msPerNote(options.bpm, options.subdivision);
  const firstNoteMs = beatMs * countOffBeats;

  const countOff: CountOffClick[] = Array.from({ length: countOffBeats }, (_, i) => ({
    beat: i + 1,
    timeMs: i * beatMs,
    isDownbeat: i === 0,
  }));

  const looped = loopChunk(segment, repeats);

  // Matches `buildTimeline`'s 10% gap, so repeated pitches stay legible in the
  // lane without the chunk feeling staccato.
  const durationMs = noteMs * 0.9;

  const notes: TimelineNote[] = looped.map((fingered, index) => ({
    index,
    note: fingered.note,
    timeMs: firstNoteMs + index * noteMs,
    durationMs,
    finger: fingered.finger,
    isCrossing: fingered.isCrossing,
    // A chunk is monophonic: one note per onset, so `groupIndex` tracks `index`
    // and grouped evenness reduces to the ungrouped measure exactly.
    groupIndex: index,
    groupSize: 1,
  }));

  const lastNote = notes.at(-1);
  const totalMs = lastNote === undefined ? firstNoteMs : lastNote.timeMs + noteMs;

  const firstNote = segment.notes[0];
  if (firstNote === undefined) throw new Error('Unreachable: chunk length was checked');

  return {
    timeline: {
      spec: chunkSpec(
        segment,
        firstNote.note,
        segment.hand,
        options,
        countOffBeats
      ),
      notes,
      countOff,
      msPerBeat: beatMs,
      msPerNote: noteMs,
      firstNoteMs,
      totalMs,
      groups: groupsOf(notes),
      isPolyphonic: false,
    },
    segment,
    repeats,
    notesPerRepeat: segment.notes.length,
  };
}

/**
 * Builds the chunk timeline for the crossing on a given scale degree.
 *
 * Returns `null` when the hand does not cross on that degree in the requested
 * range, which is a normal answer rather than an error: the caller is asking
 * whether a chunk exists, and a key crosses on one or two degrees out of seven.
 */
export function chunkTimelineForDegree(
  degree: number,
  options: ChunkTimelineOptions & {
    startNote: MidiNote;
    hand: Hand;
    octaves?: number;
    direction?: ChunkDirection;
    leadInNotes?: number;
    followThroughNotes?: number;
  }
): ChunkTimeline | null {
  const segment = chunkForDegree(degree, options);
  if (segment === null) return null;
  return buildChunkTimeline(segment, options);
}

/**
 * Every chunk timeline available in a range, in play order of their crossings.
 *
 * An empty array means the range contains no crossing to isolate — a range
 * shorter than the distance to the first thumb-under, for instance. A chunk
 * screen should offer nothing rather than an empty drill.
 */
export function allChunkTimelines(
  options: ChunkTimelineOptions & {
    startNote: MidiNote;
    hand: Hand;
    octaves?: number;
    direction?: ChunkDirection;
    leadInNotes?: number;
    followThroughNotes?: number;
  }
): ChunkTimeline[] {
  return chunkSegments(options).map((segment) => buildChunkTimeline(segment, options));
}

/**
 * Timeline indices at which a new pass of the loop begins, excluding the first.
 *
 * Useful for drawing the seam in the lane. Kept here rather than derived in the
 * UI so the arithmetic is unit-tested.
 */
export function repeatBoundaries(chunk: ChunkTimeline): number[] {
  const boundaries: number[] = [];
  for (let repeat = 1; repeat < chunk.repeats; repeat += 1) {
    boundaries.push(repeat * chunk.notesPerRepeat);
  }
  return boundaries;
}

/**
 * Indices of every crossing note across the whole loop.
 *
 * The crossing is flagged on each repeat, so this is one index per pass. The
 * results card wants these to report how the crossing itself went, separately
 * from the notes around it.
 */
export function crossingNoteIndices(chunk: ChunkTimeline): number[] {
  return chunk.timeline.notes.filter((n) => n.isCrossing).map((n) => n.index);
}
