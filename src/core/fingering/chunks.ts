/**
 * Chunk segments: the few notes either side of one scale crossing.
 *
 * This is the "deep practice" idea from the curriculum made concrete. Rather
 * than run a whole scale and hope the thumb-under improves by exposure, a chunk
 * drill isolates a single crossing, surrounds it with a note or two of approach
 * and a note or two of follow-through, and loops just that.
 *
 * Why the surrounding notes matter: the crossing note on its own is trivial.
 * What breaks evenness is the *transition* — the hand shape changing while the
 * pulse is supposed to stay level. So a chunk is always a short run through the
 * crossing, never the crossing note alone.
 *
 * Everything here is display-and-sequence data. The prescribed fingers ride
 * along because the player needs to see them, but a chunk drill cannot and does
 * not verify which finger was used: MIDI carries pitch, velocity and channel,
 * and nothing else. A drill built on this must never claim to have seen the
 * thumb pass under. What it can honestly measure is what `core/scoring` already
 * measures — did the right pitches arrive, on time, at an even weight.
 *
 * Pure module: no clock, no I/O. Octave ranges are plain MIDI numbers.
 */

import { pitchClassName, pitchClassOf, type MidiNote, type PitchClass } from '../theory/pitch';
import { scaleNotes, scaleNotesUpDown, type KeyContext } from '../theory/scale';
import {
  crossingIndicesForRun,
  crossingKind,
  majorScaleFingering,
  majorScaleFingeringUpDown,
  type CrossingKind,
  type Finger,
  type FingeredNote,
  type Hand,
} from './fingering';

/**
 * Which way the chunk runs.
 *
 * `up` and `down` isolate the crossing in one direction, which is how it is
 * practised first. `upDown` turns the chunk around at each end, which is harder
 * and is the form worth reaching: the same physical spot has to work in both
 * directions.
 */
export type ChunkDirection = 'up' | 'down' | 'upDown';

/** How many notes of context sit either side of the crossing by default. */
export const DEFAULT_LEAD_IN_NOTES = 2;
export const DEFAULT_FOLLOW_THROUGH_NOTES = 2;

/** Loop repeat count used when a caller does not choose one. */
export const DEFAULT_CHUNK_REPEATS = 4;

export interface ChunkSegment {
  /** The notes of the chunk in play order, with their prescribed fingers. */
  readonly notes: readonly FingeredNote[];
  /**
   * Index within `notes` of the note the crossing lands on — the note most
   * likely to be rushed or bumped, and the one worth drawing attention to.
   */
  readonly crossingIndex: number;
  /** Whether the thumb passes under or a finger crosses over. */
  readonly kind: CrossingKind;
  /** Finger leaving the previous note, and the finger that lands. Display only. */
  readonly fromFinger: Finger;
  readonly toFinger: Finger;
  /** Pitch either side of the crossing. */
  readonly fromNote: MidiNote;
  readonly toNote: MidiNote;
  /** 1-based scale degree the crossing lands on, within its octave. */
  readonly degree: number;
  readonly hand: Hand;
  readonly direction: ChunkDirection;
}

export interface ChunkOptions {
  /** Notes of approach before the crossing. Clamped to what the run provides. */
  readonly leadInNotes?: number;
  /** Notes of follow-through after the crossing. Clamped likewise. */
  readonly followThroughNotes?: number;
}

interface FingeredRun {
  readonly notes: MidiNote[];
  readonly fingers: Finger[];
}

/**
 * The full fingered run a chunk is carved out of.
 *
 * Descending runs are the ascending run reversed, notes and fingers together,
 * which is both standard practice and the only way the two stay in step.
 */
function fingeredRun(
  startNote: MidiNote,
  hand: Hand,
  octaves: number,
  direction: ChunkDirection
): FingeredRun {
  const tonic = pitchClassOf(startNote);

  if (direction === 'upDown') {
    return {
      notes: scaleNotesUpDown(startNote, 'major', octaves),
      fingers: majorScaleFingeringUpDown(tonic, hand, octaves),
    };
  }

  const notes = scaleNotes(startNote, 'major', octaves);
  const fingers = majorScaleFingering(tonic, hand, octaves);

  if (direction === 'down') {
    return { notes: [...notes].reverse(), fingers: [...fingers].reverse() };
  }
  return { notes, fingers };
}

function clampContext(requested: number | undefined, fallback: number): number {
  const value = requested ?? fallback;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`context note count must be a non-negative integer, got ${value}`);
  }
  return value;
}

/**
 * Every chunk segment in a scale run, one per crossing.
 *
 * A run with no crossing yields an empty array rather than throwing. That is a
 * real case, not an error: a range too short to contain a crossing simply has
 * nothing to isolate, and the caller — a screen offering chunks to practise —
 * needs to be able to ask and be told "none here".
 *
 * Duplicate crossings are not merged. Two octaves of C major right hand cross
 * three times, and each is a separate chunk even though two of them are the same
 * shape an octave apart, because the player practises them in a specific
 * register.
 */
export function chunkSegments(options: {
  startNote: MidiNote;
  hand: Hand;
  octaves?: number;
  direction?: ChunkDirection;
  leadInNotes?: number;
  followThroughNotes?: number;
}): ChunkSegment[] {
  const octaves = options.octaves ?? 1;
  if (octaves < 1 || !Number.isInteger(octaves)) {
    throw new Error(`octaves must be a positive integer, got ${octaves}`);
  }

  const direction = options.direction ?? 'up';
  const leadIn = clampContext(options.leadInNotes, DEFAULT_LEAD_IN_NOTES);
  const followThrough = clampContext(options.followThroughNotes, DEFAULT_FOLLOW_THROUGH_NOTES);

  const { notes, fingers } = fingeredRun(options.startNote, options.hand, octaves, direction);
  const crossings = crossingIndicesForRun(notes, fingers, options.hand);

  return crossings.map((crossing) => {
    // At least one note of lead-in, always. A crossing is a *transition*, and
    // the landing note alone cannot express it — there has to be a note to come
    // from. Beyond that, clamped to the run so a crossing near either end
    // yields a shorter chunk rather than one padded with out-of-scale notes.
    const from = Math.max(0, crossing - Math.max(1, leadIn));
    const to = Math.min(notes.length - 1, crossing + followThrough);

    const segmentNotes: FingeredNote[] = [];
    for (let i = from; i <= to; i += 1) {
      const note = notes[i];
      const finger = fingers[i];
      if (note === undefined || finger === undefined) continue;
      segmentNotes.push({ note, finger, isCrossing: i === crossing });
    }

    const fromFinger = fingers[crossing - 1];
    const toFinger = fingers[crossing];
    const fromNote = notes[crossing - 1];
    const toNote = notes[crossing];
    if (
      fromFinger === undefined ||
      toFinger === undefined ||
      fromNote === undefined ||
      toNote === undefined
    ) {
      throw new Error('Unreachable: a crossing always has a note either side of it');
    }

    return {
      notes: segmentNotes,
      crossingIndex: crossing - from,
      kind: crossingKind(fromFinger, toFinger),
      fromFinger,
      toFinger,
      fromNote,
      toNote,
      degree: degreeOfCrossing(toNote, options.startNote),
      hand: options.hand,
      direction,
    };
  });
}

/**
 * 1-based scale degree of a note relative to the tonic it was generated from.
 *
 * Derived from the pitch-class distance rather than from the run index, so it is
 * the same number whichever direction the run was travelling when it arrived
 * there. Degree 1 is the tonic.
 */
function degreeOfCrossing(note: MidiNote, tonicNote: MidiNote): number {
  const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11];
  const interval = pitchClassOf(note - pitchClassOf(tonicNote));
  const index = MAJOR_STEPS.indexOf(interval);
  // A crossing always lands on a scale note, so the lookup cannot fail; the
  // guard exists so a future non-diatonic caller fails loudly instead of
  // reporting degree 0.
  if (index === -1) {
    throw new Error(`Note ${note} is not a degree of the scale on ${tonicNote}`);
  }
  return index + 1;
}

/**
 * The chunk for one crossing, chosen by 1-based scale degree.
 *
 * Returns `null` when the hand does not cross on that degree, which is the
 * common case: a key crosses on one or two degrees out of seven. Selecting by
 * degree rather than by array index means a caller can say "drill the crossing
 * on the 4th" without first knowing how many crossings the run contains.
 */
export function chunkForDegree(
  degree: number,
  options: {
    startNote: MidiNote;
    hand: Hand;
    octaves?: number;
    direction?: ChunkDirection;
    leadInNotes?: number;
    followThroughNotes?: number;
  }
): ChunkSegment | null {
  return chunkSegments(options).find((segment) => segment.degree === degree) ?? null;
}

/**
 * Repeats a chunk's notes into a loop body.
 *
 * The loop is the whole point of a chunk drill: one pass through a crossing
 * proves nothing, and the curriculum's advice is to work the segment until it is
 * even. Repeats are laid out end to end with no gap, so the drill has a
 * continuous pulse and the scorer's inter-onset measure spans the seams — a
 * player who hesitates before restarting the chunk should see that in their
 * evenness, because that hesitation is exactly the thing being trained out.
 *
 * The `isCrossing` flag is preserved on every repeat, so the crossing is
 * highlighted each time round rather than only on the first pass.
 */
export function loopChunk(segment: ChunkSegment, repeats: number): FingeredNote[] {
  if (repeats < 1 || !Number.isInteger(repeats)) {
    throw new Error(`repeats must be a positive integer, got ${repeats}`);
  }

  const looped: FingeredNote[] = [];
  for (let i = 0; i < repeats; i += 1) {
    looped.push(...segment.notes);
  }
  return looped;
}

/** Notes of a chunk without the fingering, for callers that only need pitch. */
export function chunkNotes(segment: ChunkSegment): MidiNote[] {
  return segment.notes.map((n) => n.note);
}

/** Prescribed fingers of a chunk, in play order. Display only — never scored. */
export function chunkFingers(segment: ChunkSegment): Finger[] {
  return segment.notes.map((n) => n.finger);
}

/**
 * Degrees on which a hand crosses, as MIDI-anchored chunk metadata.
 *
 * `crossingDegrees` in `fingering.ts` answers the same question for a bare
 * pitch class. This variant reports what the chunk builder will actually
 * produce for a concrete register and direction, which can differ: an
 * up-and-down pass crosses in both directions, and a range shorter than an
 * octave may not reach a crossing at all.
 */
export function chunkDegrees(options: {
  startNote: MidiNote;
  hand: Hand;
  octaves?: number;
  direction?: ChunkDirection;
}): number[] {
  const degrees = chunkSegments(options).map((s) => s.degree);
  return [...new Set(degrees)].sort((a, b) => a - b);
}

/**
 * True when a scale run contains a crossing to isolate.
 *
 * Worth asking before offering a chunk drill: a screen should not present an
 * empty practice option.
 */
export function hasCrossing(options: {
  startNote: MidiNote;
  hand: Hand;
  octaves?: number;
  direction?: ChunkDirection;
}): boolean {
  return chunkSegments(options).length > 0;
}

/**
 * Coaching description of one chunk.
 *
 * Takes an explicit `KeyContext` because a note name without a spelling
 * preference is a bug: the crossing note of an Eb major scale is `Ab`, never
 * `G#`, and only the key knows that.
 *
 * Describes the *move* rather than judging it, and never asserts that the app
 * can see which finger played — the fingers named here are the prescribed ones.
 * Tone rules: encouraging, specific, challenge-framed.
 */
export function describeChunk(segment: ChunkSegment, key: KeyContext): string {
  const from = pitchClassName(pitchClassOf(segment.fromNote), key.spelling);
  const to = pitchClassName(pitchClassOf(segment.toNote), key.spelling);

  const move =
    segment.kind === 'thumbUnder'
      ? `thumb under from ${from} to ${to}`
      : `finger ${segment.toFinger} over the thumb, ${from} to ${to}`;
  const handLabel = segment.hand === 'right' ? 'Right hand' : 'Left hand';

  return `${handLabel}: ${move}. Keep every note the same weight.`;
}

/**
 * Pitch classes a chunk touches, for the keyboard diagram.
 *
 * Returned as a set-like sorted array rather than in play order, because the
 * diagram highlights keys and does not care how often each is struck.
 */
export function chunkPitchClasses(segment: ChunkSegment): PitchClass[] {
  const classes = segment.notes.map((n) => pitchClassOf(n.note));
  return [...new Set(classes)].sort((a, b) => a - b);
}
