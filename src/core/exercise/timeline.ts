/**
 * Exercise specification and note-timeline generation.
 *
 * An `ExerciseSpec` describes *what* to play (key, hand, scale shape) and *how
 * fast* (bpm, subdivision). `buildTimeline` turns that into a `NoteTimeline`:
 * a flat list of expected notes at absolute millisecond offsets, which is the
 * single source of truth for both the falling-note lane and the scoring matcher.
 *
 * Time zero is the moment the attempt starts. The count-off occupies negative
 * space in musical terms but positive space here: bar 1 is the count-off, and
 * the first played note lands at the top of bar 2. Keeping everything on one
 * non-negative millisecond axis means the renderer and the scorer never
 * disagree about where "now" is.
 *
 * Pure module: no clock, no audio. Callers supply the wall-clock start time and
 * add it to these offsets themselves.
 */

import type { MidiNote } from '../theory/pitch';
import type { ScaleType } from '../theory/scale';
import { scaleNotes, scaleNotesUpDown } from '../theory/scale';
import {
  crossingIndices,
  majorScaleFingering,
  majorScaleFingeringUpDown,
  type Finger,
  type Hand,
} from '../fingering/fingering';

/**
 * Rhythmic subdivisions, in the order the practice ladder climbs them.
 * These are note values per beat, not per bar.
 */
export type Subdivision = 'whole' | 'half' | 'quarter' | 'eighth' | 'sixteenth';

export const SUBDIVISION_ORDER: readonly Subdivision[] = [
  'whole',
  'half',
  'quarter',
  'eighth',
  'sixteenth',
];

/** Tempo rungs of the ladder, in bpm. */
export const TEMPO_LADDER: readonly number[] = [60, 70, 80, 90, 100, 110, 120];

/** How many beats long each subdivision's note is, in 4/4. */
const BEATS_PER_NOTE: Readonly<Record<Subdivision, number>> = {
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  sixteenth: 0.25,
};

/** Which direction the scale runs. */
export type Direction = 'up' | 'down' | 'upDown';

export interface ExerciseSpec {
  /** Sounding tonic, e.g. 60 for a C major scale starting at middle C. */
  readonly startNote: MidiNote;
  readonly scaleType: ScaleType;
  readonly hand: Hand;
  readonly octaves: number;
  readonly direction: Direction;
  readonly bpm: number;
  readonly subdivision: Subdivision;
  /** Beats of count-off before the first note. One bar of 4/4 by default. */
  readonly countOffBeats: number;
}

export interface TimelineNote {
  /** Position in the expected-note sequence, 0-based. */
  readonly index: number;
  readonly note: MidiNote;
  /** Onset in milliseconds from the start of the attempt, count-off included. */
  readonly timeMs: number;
  /** Intended duration in milliseconds. */
  readonly durationMs: number;
  /**
   * Prescribed finger, or `null` when no fingering is defined for this shape.
   * Display only — never scored, because MIDI cannot report finger use.
   */
  readonly finger: Finger | null;
  /** True when this note is reached by a thumb-under or finger-over move. */
  readonly isCrossing: boolean;
}

export interface CountOffClick {
  /** 1-based beat number within the count-off. */
  readonly beat: number;
  readonly timeMs: number;
  /** True on beat 1, which the metronome accents. */
  readonly isDownbeat: boolean;
}

export interface NoteTimeline {
  readonly spec: ExerciseSpec;
  readonly notes: readonly TimelineNote[];
  readonly countOff: readonly CountOffClick[];
  /** Milliseconds per beat at this tempo. */
  readonly msPerBeat: number;
  /** Milliseconds between consecutive note onsets. */
  readonly msPerNote: number;
  /** When the count-off ends and the first note is due. */
  readonly firstNoteMs: number;
  /** Total attempt length, including count-off and the final note's duration. */
  readonly totalMs: number;
}

/** Milliseconds per beat for a tempo. */
export function msPerBeat(bpm: number): number {
  if (bpm <= 0) throw new Error(`bpm must be positive, got ${bpm}`);
  return 60_000 / bpm;
}

/** Milliseconds between note onsets for a tempo and subdivision. */
export function msPerNote(bpm: number, subdivision: Subdivision): number {
  return msPerBeat(bpm) * BEATS_PER_NOTE[subdivision];
}

/** Beats occupied by one note of the given subdivision. */
export function beatsPerNote(subdivision: Subdivision): number {
  return BEATS_PER_NOTE[subdivision];
}

/**
 * The note sequence for a spec, without timing.
 *
 * Fingering is attached only for major scales, since that is the only shape the
 * fingering tables cover. Other scale types return `null` fingers rather than
 * inventing plausible-looking numbers.
 */
export function exerciseNotes(spec: ExerciseSpec): {
  notes: MidiNote[];
  fingers: (Finger | null)[];
  crossings: Set<number>;
} {
  const { startNote, scaleType, hand, octaves, direction } = spec;

  const ascending =
    direction === 'upDown'
      ? scaleNotesUpDown(startNote, scaleType, octaves)
      : scaleNotes(startNote, scaleType, octaves);

  const notes = direction === 'down' ? [...ascending].reverse() : ascending;

  if (scaleType !== 'major') {
    return {
      notes,
      fingers: notes.map(() => null),
      crossings: new Set<number>(),
    };
  }

  const tonic = ((startNote % 12) + 12) % 12;
  const ascendingFingers =
    direction === 'upDown'
      ? majorScaleFingeringUpDown(tonic, hand, octaves)
      : majorScaleFingering(tonic, hand, octaves);

  const fingers = direction === 'down' ? [...ascendingFingers].reverse() : ascendingFingers;

  return {
    notes,
    fingers,
    crossings: new Set(crossingIndices(fingers, hand)),
  };
}

/**
 * Builds the timeline for an exercise.
 *
 * Onsets are computed as `firstNoteMs + index * msPerNote` rather than by
 * accumulating a running total, so floating-point error cannot drift over a
 * long run — the last note of a 3-octave sixteenth-note pass is as accurate as
 * the first.
 *
 * Notes are given a duration slightly shorter than the gap to the next onset so
 * that consecutive same-pitch notes remain visually and audibly distinct.
 */
export function buildTimeline(spec: ExerciseSpec): NoteTimeline {
  if (spec.octaves < 1 || !Number.isInteger(spec.octaves)) {
    throw new Error(`octaves must be a positive integer, got ${spec.octaves}`);
  }
  if (spec.countOffBeats < 0 || !Number.isInteger(spec.countOffBeats)) {
    throw new Error(`countOffBeats must be a non-negative integer, got ${spec.countOffBeats}`);
  }

  const beatMs = msPerBeat(spec.bpm);
  const noteMs = msPerNote(spec.bpm, spec.subdivision);
  const firstNoteMs = beatMs * spec.countOffBeats;

  const countOff: CountOffClick[] = Array.from({ length: spec.countOffBeats }, (_, i) => ({
    beat: i + 1,
    timeMs: i * beatMs,
    isDownbeat: i === 0,
  }));

  const { notes, fingers, crossings } = exerciseNotes(spec);

  // A 10% gap keeps repeated pitches legible in the lane without making the
  // notes feel staccato.
  const durationMs = noteMs * 0.9;

  const timelineNotes: TimelineNote[] = notes.map((note, index) => ({
    index,
    note,
    timeMs: firstNoteMs + index * noteMs,
    durationMs,
    finger: fingers[index] ?? null,
    isCrossing: crossings.has(index),
  }));

  const lastNote = timelineNotes.at(-1);
  const totalMs = lastNote === undefined ? firstNoteMs : lastNote.timeMs + noteMs;

  return {
    spec,
    notes: timelineNotes,
    countOff,
    msPerBeat: beatMs,
    msPerNote: noteMs,
    firstNoteMs,
    totalMs,
  };
}

/** Convenience constructor with the standard one-bar 4/4 count-off. */
export function scaleExercise(options: {
  startNote: MidiNote;
  hand: Hand;
  bpm: number;
  subdivision: Subdivision;
  scaleType?: ScaleType;
  octaves?: number;
  direction?: Direction;
  countOffBeats?: number;
}): ExerciseSpec {
  return {
    startNote: options.startNote,
    scaleType: options.scaleType ?? 'major',
    hand: options.hand,
    octaves: options.octaves ?? 1,
    direction: options.direction ?? 'upDown',
    bpm: options.bpm,
    subdivision: options.subdivision,
    countOffBeats: options.countOffBeats ?? 4,
  };
}

/**
 * The difficulty ladder: every subdivision crossed with every tempo.
 *
 * Ordered so that difficulty increases monotonically — all tempos of one
 * subdivision before moving to the next — which is how the practice material
 * is structured and how the endurance drill walks it.
 */
export function difficultyLadder(): { subdivision: Subdivision; bpm: number }[] {
  const rungs: { subdivision: Subdivision; bpm: number }[] = [];
  for (const subdivision of SUBDIVISION_ORDER) {
    for (const bpm of TEMPO_LADDER) {
      rungs.push({ subdivision, bpm });
    }
  }
  return rungs;
}

/** Index of a rung in the ladder, or -1 if the combination is not a rung. */
export function ladderIndex(subdivision: Subdivision, bpm: number): number {
  return difficultyLadder().findIndex((r) => r.subdivision === subdivision && r.bpm === bpm);
}

/**
 * The next rung down, for automatic tempo back-off.
 *
 * The practice guidance is to back up and review slower tempos when accuracy
 * slips, so a drill that scores below its threshold drops one rung rather than
 * letting the player drill in mistakes. Returns `null` at the bottom of the
 * ladder.
 */
export function previousRung(
  subdivision: Subdivision,
  bpm: number
): { subdivision: Subdivision; bpm: number } | null {
  const ladder = difficultyLadder();
  const index = ladderIndex(subdivision, bpm);
  if (index <= 0) return null;
  return ladder[index - 1] ?? null;
}

/** The next rung up, or `null` at the top of the ladder. */
export function nextRung(
  subdivision: Subdivision,
  bpm: number
): { subdivision: Subdivision; bpm: number } | null {
  const ladder = difficultyLadder();
  const index = ladderIndex(subdivision, bpm);
  if (index === -1 || index >= ladder.length - 1) return null;
  return ladder[index + 1] ?? null;
}

/**
 * Notes expected within a time window, for lane culling.
 *
 * The lane only draws what is about to arrive; at sixteenth notes over three
 * octaves there is no reason to lay out the whole run every frame.
 */
export function notesInWindow(
  timeline: NoteTimeline,
  fromMs: number,
  toMs: number
): readonly TimelineNote[] {
  return timeline.notes.filter((n) => n.timeMs >= fromMs && n.timeMs <= toMs);
}
