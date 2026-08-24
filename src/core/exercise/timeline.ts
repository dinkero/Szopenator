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
  /**
   * Which onset group this note belongs to, 0-based.
   *
   * A chord is *N expected notes sharing one group*, not one expected note
   * carrying N pitches. That distinction is load-bearing: `index` is the key
   * used by `NoteLane`'s resolved map, `HitResult.noteIndex`, `LiveHit.noteIndex`
   * and `LiveScorer`'s slot array, and the scorer genuinely does match each
   * chord tone as a separate expectation. What those consumers lacked was only
   * the *simultaneity fact*, so it is added beside `index` rather than changing
   * its cardinality.
   *
   * For a monophonic timeline this equals `index`.
   */
  readonly groupIndex: number;
  /** How many notes share this onset. 1 for every monophonic note. */
  readonly groupSize: number;
}

/**
 * One onset in a timeline: a single note, or every note of a chord.
 *
 * Carried alongside `notes` rather than replacing it, so the flat per-note list
 * every existing consumer reads stays exactly as it was.
 */
export interface NoteGroup {
  readonly groupIndex: number;
  /** Onset in milliseconds from the start of the attempt. */
  readonly timeMs: number;
  /** Indices into `NoteTimeline.notes`, ascending. */
  readonly noteIndices: readonly number[];
  /** The sounding notes of this onset, ascending by pitch. */
  readonly notes: readonly MidiNote[];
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
  /**
   * Onsets in time order. One entry per distinct onset, so a four-note chord is
   * one group of four rather than four groups of one.
   */
  readonly groups: readonly NoteGroup[];
  /** True when any group holds more than one note. */
  readonly isPolyphonic: boolean;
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
 * The subdivision that lasts a given number of beats, or `null`.
 *
 * The reverse of `beatsPerNote`. A chord timeline is specified in beats per
 * chord, but `NoteTimeline.spec` carries a `Subdivision`, and inventing a
 * plausible-looking one for an unrepresentable duration would put `msPerNote`
 * and the spec out of step. Callers get `null` and must decide.
 */
export function subdivisionForBeats(beats: number): Subdivision | null {
  return SUBDIVISION_ORDER.find((s) => BEATS_PER_NOTE[s] === beats) ?? null;
}

/**
 * Collects notes into onset groups.
 *
 * Grouping is by the `groupIndex` the builder already assigned rather than by
 * comparing `timeMs` values, because float equality is not a sound basis for
 * "these notes are simultaneous" — and the builder knows the answer exactly.
 *
 * Used by every builder, monophonic ones included, so the back-compat invariant
 * (`groupIndex === index`, `groupSize === 1`, one group per note) is produced by
 * the same code that produces the polyphonic case rather than asserted twice.
 */
export function groupsOf(notes: readonly TimelineNote[]): NoteGroup[] {
  const byGroup = new Map<number, TimelineNote[]>();

  for (const note of notes) {
    const existing = byGroup.get(note.groupIndex);
    if (existing === undefined) byGroup.set(note.groupIndex, [note]);
    else existing.push(note);
  }

  return [...byGroup.entries()]
    .sort(([a], [b]) => a - b)
    .map(([groupIndex, members]) => {
      const ascending = [...members].sort((a, b) => a.note - b.note);
      const first = members[0];
      return {
        groupIndex,
        // Every member of a group shares one onset by construction.
        timeMs: first?.timeMs ?? 0,
        noteIndices: ascending.map((n) => n.index),
        notes: ascending.map((n) => n.note),
      };
    });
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
    // A scale run is one note per onset: `index` and `groupIndex` coincide, and
    // every group has size 1. This is the monophonic parity case that keeps
    // grouped evenness bit-identical to the ungrouped measure.
    groupIndex: index,
    groupSize: 1,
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
    groups: groupsOf(timelineNotes),
    isPolyphonic: false,
  };
}

export interface ChordTimelineSpec {
  /**
   * The chords, in play order. `notes` are sounding MIDI notes — build them with
   * `core/theory/chord`'s `buildChord` rather than assembling pitches here, so
   * voicing and slash-bass rules live in one place. `symbol` is the display
   * string, which the caller already has from `chordSymbol`.
   */
  readonly chords: readonly { readonly notes: readonly MidiNote[]; readonly symbol: string }[];
  readonly bpm: number;
  readonly beatsPerChord: number;
  readonly countOffBeats: number;
}

/**
 * A chord timeline, plus the symbols it was built from.
 *
 * The symbols ride alongside rather than inside `NoteTimeline` for the same
 * reason `ChunkTimeline` carries its segment: `NoteTimeline` is a fixed shape
 * shared with scale drills, and a chord screen needs to name what it is asking
 * for. Letter names and chord symbols only — never staff notation.
 */
export interface ChordTimeline {
  readonly timeline: NoteTimeline;
  /** One symbol per group, indexed by `groupIndex`. */
  readonly symbols: readonly string[];
}

/**
 * Lays a chord sequence out in time.
 *
 * Every note of a chord gets its own `index` and its own entry in `notes`, so
 * the live scorer, `matchEvents` and the lane all keep working per pitch exactly
 * as they do for a scale. The chord-ness is expressed only through the shared
 * `groupIndex`, which is what grouped evenness reads.
 *
 * Onsets are `firstNoteMs + groupIndex * chordMs` rather than an accumulated
 * running total, matching `buildTimeline` and `buildChunkTimeline`: two modules
 * that disagree about where a beat sits would put the lane and the scorer out of
 * step.
 *
 * Fingering is `null` throughout. The fingering tables cover major scales, not
 * chord voicings, and fabricating plausible-looking finger numbers for a chord
 * would be exactly the overclaim `AGENTS.md` forbids.
 */
export function buildChordTimeline(spec: ChordTimelineSpec): ChordTimeline {
  if (spec.chords.length === 0) {
    throw new Error('Cannot build a chord timeline with no chords');
  }
  if (spec.countOffBeats < 0 || !Number.isInteger(spec.countOffBeats)) {
    throw new Error(`countOffBeats must be a non-negative integer, got ${spec.countOffBeats}`);
  }
  if (spec.beatsPerChord <= 0) {
    throw new Error(`beatsPerChord must be positive, got ${spec.beatsPerChord}`);
  }

  const emptyChord = spec.chords.findIndex((c) => c.notes.length === 0);
  if (emptyChord !== -1) {
    throw new Error(`Chord at position ${emptyChord} has no notes`);
  }

  const beatMs = msPerBeat(spec.bpm);
  const chordMs = beatMs * spec.beatsPerChord;
  const firstNoteMs = beatMs * spec.countOffBeats;

  const countOff: CountOffClick[] = Array.from({ length: spec.countOffBeats }, (_, i) => ({
    beat: i + 1,
    timeMs: i * beatMs,
    isDownbeat: i === 0,
  }));

  // Matches the 10% gap the other builders use, so repeated voicings stay
  // legible in the lane without the progression feeling staccato.
  const durationMs = chordMs * 0.9;

  const notes: TimelineNote[] = [];
  spec.chords.forEach((chord, groupIndex) => {
    const ascending = [...chord.notes].sort((a, b) => a - b);
    for (const note of ascending) {
      notes.push({
        index: notes.length,
        note,
        timeMs: firstNoteMs + groupIndex * chordMs,
        durationMs,
        finger: null,
        isCrossing: false,
        groupIndex,
        groupSize: ascending.length,
      });
    }
  });

  const lastGroupStart = firstNoteMs + (spec.chords.length - 1) * chordMs;
  const totalMs = lastGroupStart + chordMs;

  const lowest = notes.reduce((min, n) => Math.min(min, n.note), Number.POSITIVE_INFINITY);

  /*
   * The spec a chord timeline reports.
   *
   * `NoteTimeline.spec` is part of a shape shared with scale drills and screens
   * read `countOffBeats` and `bpm` off it, so it has to be filled in. Every
   * field is set to something true of the actual material rather than to a
   * flattering default: the lowest sounding note really is where this starts,
   * and `octaves: 1` because a voicing spans far less than the ladder's idea of
   * an octave run. `subdivision` is only representable when the chord lasts a
   * ladder duration; a 3-beat chord has no honest answer, so it falls back to
   * `quarter` and `msPerNote` carries the real figure.
   */
  const subdivision = subdivisionForBeats(spec.beatsPerChord) ?? 'quarter';

  return {
    timeline: {
      spec: {
        startNote: Number.isFinite(lowest) ? lowest : 60,
        scaleType: 'major',
        hand: 'right',
        octaves: 1,
        direction: 'up',
        bpm: spec.bpm,
        subdivision,
        countOffBeats: spec.countOffBeats,
      },
      notes,
      countOff,
      msPerBeat: beatMs,
      // The gap between *onsets*, which for a chord timeline is the gap between
      // chords. A chord's own notes share an onset, so they contribute no gap.
      msPerNote: chordMs,
      firstNoteMs,
      totalMs,
      groups: groupsOf(notes),
      isPolyphonic: notes.some((n) => n.groupSize > 1),
    },
    symbols: spec.chords.map((c) => c.symbol),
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
