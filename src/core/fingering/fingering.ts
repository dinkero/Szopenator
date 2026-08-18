/**
 * Standard scale fingerings for the 12 major keys, both hands.
 *
 * These are authored from standard piano pedagogy (the conventional fingerings
 * taught for major scales, where the thumb is kept off black keys and the
 * crossings fall on fixed scale degrees). The curriculum source deliberately
 * declines to supply scale fingerings, so nothing here is transcribed from it.
 *
 * IMPORTANT: fingering in this app is **prescribed, never detected**. MIDI
 * carries note number, velocity and channel — it cannot tell you which finger
 * pressed a key. Everything here exists to be *displayed* as guidance. No
 * scoring path may consume it as if it were observed fact.
 */

import { SEMITONES_PER_OCTAVE, type MidiNote, type PitchClass } from '../theory/pitch';
import { pitchClassOf } from '../theory/pitch';

/** Finger numbers use the universal piano convention: 1 = thumb, 5 = little finger. */
export type Finger = 1 | 2 | 3 | 4 | 5;

export type Hand = 'right' | 'left';

/** A note paired with the finger prescribed to play it. */
export interface FingeredNote {
  readonly note: MidiNote;
  readonly finger: Finger;
  /** True when reaching this note requires a thumb-under or finger-over move. */
  readonly isCrossing: boolean;
}

/**
 * A scale fingering, expressed so it can be extended over any number of octaves.
 *
 * `cycle` holds the finger for each of the seven scale degrees as played
 * *mid-scale*, i.e. when the tonic arrives at an octave boundary rather than at
 * the very start. `start` and `terminal` override the first and last notes,
 * which is what makes a one-octave C major right hand read `1 2 3 1 2 3 4 5`
 * while two octaves read `1 2 3 1 2 3 4 1 2 3 1 2 3 4 5`.
 */
interface FingeringPattern {
  readonly cycle: readonly [Finger, Finger, Finger, Finger, Finger, Finger, Finger];
  readonly start: Finger;
  readonly terminal: Finger;
}

/**
 * Right-hand major scale fingerings, indexed by tonic pitch class.
 *
 * The seven "white-key group" scales (C G D A E B, plus F) share the familiar
 * 1-2-3 / 1-2-3-4 shape. The black-key tonics start on 2, 3 or 4 so that the
 * thumb still lands only on white keys.
 */
const RIGHT_HAND_MAJOR: Readonly<Record<PitchClass, FingeringPattern>> = {
  // C: thumbs on C and F
  0: { cycle: [1, 2, 3, 1, 2, 3, 4], start: 1, terminal: 5 },
  // Db: thumbs on F and C
  1: { cycle: [2, 3, 1, 2, 3, 4, 1], start: 2, terminal: 2 },
  // D: thumbs on D and G
  2: { cycle: [1, 2, 3, 1, 2, 3, 4], start: 1, terminal: 5 },
  // Eb: thumbs on F and C
  3: { cycle: [3, 1, 2, 3, 4, 1, 2], start: 3, terminal: 3 },
  // E: thumbs on E and A
  4: { cycle: [1, 2, 3, 1, 2, 3, 4], start: 1, terminal: 5 },
  // F: thumbs on F and C — the one white-key scale with a 4-finger group first
  5: { cycle: [1, 2, 3, 4, 1, 2, 3], start: 1, terminal: 4 },
  // F#: thumbs on B and E#
  6: { cycle: [2, 3, 4, 1, 2, 3, 1], start: 2, terminal: 2 },
  // G: thumbs on G and C
  7: { cycle: [1, 2, 3, 1, 2, 3, 4], start: 1, terminal: 5 },
  // Ab: thumbs on C and F
  8: { cycle: [3, 4, 1, 2, 3, 1, 2], start: 3, terminal: 3 },
  // A: thumbs on A and D
  9: { cycle: [1, 2, 3, 1, 2, 3, 4], start: 1, terminal: 5 },
  // Bb: thumbs on C and F
  10: { cycle: [4, 1, 2, 3, 1, 2, 3], start: 4, terminal: 4 },
  // B: thumbs on B and E
  11: { cycle: [1, 2, 3, 1, 2, 3, 4], start: 1, terminal: 5 },
};

/**
 * Left-hand major scale fingerings, indexed by tonic pitch class.
 *
 * Ascending, the left hand runs 5-4-3-2-1 downward through the fingers and then
 * crosses 3 or 4 over the thumb. The little finger appears only on the very
 * first note, which is why `start` differs from `cycle[0]` for most keys.
 */
const LEFT_HAND_MAJOR: Readonly<Record<PitchClass, FingeringPattern>> = {
  // C: thumbs on C and G
  0: { cycle: [1, 4, 3, 2, 1, 3, 2], start: 5, terminal: 1 },
  // Db: thumbs on F and C
  1: { cycle: [3, 2, 1, 4, 3, 2, 1], start: 3, terminal: 3 },
  // D: thumbs on D and A
  2: { cycle: [1, 4, 3, 2, 1, 3, 2], start: 5, terminal: 1 },
  // Eb: thumbs on G and D
  3: { cycle: [3, 2, 1, 4, 3, 2, 1], start: 3, terminal: 3 },
  // E: thumbs on E and B
  4: { cycle: [1, 4, 3, 2, 1, 3, 2], start: 5, terminal: 1 },
  // F: thumbs on F and C
  5: { cycle: [1, 4, 3, 2, 1, 3, 2], start: 5, terminal: 1 },
  // F#: thumbs on B and E#
  6: { cycle: [4, 3, 2, 1, 3, 2, 1], start: 4, terminal: 4 },
  // G: thumbs on G and D
  7: { cycle: [1, 4, 3, 2, 1, 3, 2], start: 5, terminal: 1 },
  // Ab: thumbs on C and G
  8: { cycle: [3, 2, 1, 4, 3, 2, 1], start: 3, terminal: 3 },
  // A: thumbs on A and E
  9: { cycle: [1, 4, 3, 2, 1, 3, 2], start: 5, terminal: 1 },
  // Bb: thumbs on D and A
  10: { cycle: [3, 2, 1, 4, 3, 2, 1], start: 3, terminal: 3 },
  // B: thumbs on B and E
  11: { cycle: [1, 3, 2, 1, 4, 3, 2], start: 4, terminal: 1 },
};

function patternFor(tonic: PitchClass, hand: Hand): FingeringPattern {
  const table = hand === 'right' ? RIGHT_HAND_MAJOR : LEFT_HAND_MAJOR;
  const pattern = table[pitchClassOf(tonic)];
  if (pattern === undefined) {
    throw new Error(`No major-scale fingering for pitch class ${tonic}`);
  }
  return pattern;
}

/**
 * Fingering for an ascending major scale, one finger per note.
 *
 * Returns `7 * octaves + 1` fingers, matching the note count of
 * `scaleNotes(start, 'major', octaves)`.
 */
export function majorScaleFingering(
  tonic: PitchClass,
  hand: Hand,
  octaves = 1
): Finger[] {
  if (octaves < 1 || !Number.isInteger(octaves)) {
    throw new Error(`octaves must be a positive integer, got ${octaves}`);
  }

  const { cycle, start, terminal } = patternFor(tonic, hand);
  const fingers: Finger[] = [];

  for (let octave = 0; octave < octaves; octave += 1) {
    fingers.push(...cycle);
  }
  fingers.push(terminal);

  // The little finger (or the black-key start) applies only to the first note.
  fingers[0] = start;
  return fingers;
}

/**
 * Fingering for a scale played up and then back down.
 *
 * The descending fingering is the ascending one reversed, which is standard
 * practice: the same crossings occur in the opposite direction.
 */
export function majorScaleFingeringUpDown(
  tonic: PitchClass,
  hand: Hand,
  octaves = 1
): Finger[] {
  const up = majorScaleFingering(tonic, hand, octaves);
  const down = [...up].reverse().slice(1);
  return [...up, ...down];
}

/**
 * Indices at which a hand crosses, given a fingering and ascending pitch.
 *
 * Ascending, the right hand normally moves to a *higher* finger number, so a
 * drop signals the thumb passing under. The left hand normally moves to a
 * *lower* finger number, so a rise signals a finger crossing over the thumb.
 * The returned index is the note played by the crossing finger — precisely the
 * note the player is most likely to rush or bump, and the one the evenness
 * feedback should draw attention to.
 */
export function crossingIndices(fingers: readonly Finger[], hand: Hand): number[] {
  const crossings: number[] = [];

  for (let i = 1; i < fingers.length; i += 1) {
    const previous = fingers[i - 1];
    const current = fingers[i];
    if (previous === undefined || current === undefined) continue;

    const crossed = hand === 'right' ? current < previous : current > previous;
    if (crossed) crossings.push(i);
  }

  return crossings;
}

/**
 * The two physical moves a scale crossing can be.
 *
 * `thumbUnder` is the thumb passing beneath the hand to land on the next note;
 * `fingerOver` is a longer finger crossing over the stationary thumb. Both are
 * *prescribed* by the fingering table — nothing observes which finger actually
 * played, and nothing may.
 */
export type CrossingKind = 'thumbUnder' | 'fingerOver';

/**
 * Classifies a crossing from the pair of fingers either side of it.
 *
 * Every crossing in a scale fingering involves the thumb: either the thumb
 * arrives, having passed under the hand, or the thumb is left behind while a
 * longer finger crosses over it. Which of the two fingers is the thumb settles
 * it.
 *
 * A pair with no thumb on either side is not a scale crossing at all, and is
 * rejected rather than guessed at — silently reporting it as a finger-over would
 * put a wrong instruction in front of the player.
 */
export function crossingKind(fromFinger: Finger, toFinger: Finger): CrossingKind {
  if (toFinger === 1) return 'thumbUnder';
  if (fromFinger === 1) return 'fingerOver';
  throw new Error(
    `Not a crossing: neither finger ${fromFinger} nor ${toFinger} is the thumb`
  );
}

/**
 * Crossing indices for a run whose pitch direction can change, e.g. an
 * up-and-down pass.
 *
 * `crossingIndices` assumes the pitch only ever rises, which is why it can read
 * a fingering as a bare number sequence. Once a run turns around, that
 * assumption inverts: descending, the right hand's finger numbers are *supposed*
 * to fall, so a rise is the crossing. Rather than take the direction as a
 * parameter and trust the caller, this derives it per step from the notes
 * themselves, so an up-and-down pass is handled correctly across its apex.
 *
 * The rule in one line: a crossing is a step where the finger number moves
 * contrary to the direction the hand's natural finger order would take it.
 *
 * Notes and fingers must be the same length — a mismatch means notes and
 * fingering have drifted out of step, which is a caller bug rather than
 * something to paper over.
 */
export function crossingIndicesForRun(
  notes: readonly MidiNote[],
  fingers: readonly Finger[],
  hand: Hand
): number[] {
  if (notes.length !== fingers.length) {
    throw new Error(
      `notes and fingers must be the same length, got ${notes.length} and ${fingers.length}`
    );
  }

  const crossings: number[] = [];

  for (let i = 1; i < fingers.length; i += 1) {
    const previousFinger = fingers[i - 1];
    const finger = fingers[i];
    const previousNote = notes[i - 1];
    const note = notes[i];
    if (previousFinger === undefined || finger === undefined) continue;
    if (previousNote === undefined || note === undefined) continue;

    // A repeated pitch has no direction, so it cannot be a crossing.
    if (note === previousNote) continue;

    const ascending = note > previousNote;
    // Ascending, the right hand walks up through the fingers and the left hand
    // walks down. Descending, both reverse.
    const fingersShouldRise = ascending === (hand === 'right');
    const fingerRose = finger > previousFinger;

    if (fingerRose !== fingersShouldRise) crossings.push(i);
  }

  return crossings;
}

/**
 * Pairs the notes of an ascending major scale with their prescribed fingers.
 *
 * `startNote` must be a sounding tonic; its pitch class selects the fingering,
 * so the caller cannot accidentally combine an F# scale with C major fingers.
 */
export function fingerMajorScale(
  startNote: MidiNote,
  hand: Hand,
  octaves = 1
): FingeredNote[] {
  const tonic = pitchClassOf(startNote);
  const fingers = majorScaleFingering(tonic, hand, octaves);
  const crossings = new Set(crossingIndices(fingers, hand));

  return fingers.map((finger, index) => ({
    // Degrees are derived from the fingering length, so notes and fingers can
    // never drift out of step.
    note: startNote + degreeOffset(index),
    finger,
    isCrossing: crossings.has(index),
  }));
}

/** Semitone offset of the nth note of an ascending major scale from its tonic. */
function degreeOffset(index: number): number {
  const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11] as const;
  const octave = Math.floor(index / MAJOR_STEPS.length);
  const step = MAJOR_STEPS[index % MAJOR_STEPS.length];
  if (step === undefined) throw new Error('Unreachable degree index');
  return step + octave * SEMITONES_PER_OCTAVE;
}

/**
 * Scale degrees (1-based) on which this hand crosses, for a single octave.
 *
 * Used by the chunk drills, which isolate one crossing and loop it: the
 * curriculum's "deep practice" advice applied to the exact spot that breaks
 * evenness.
 */
export function crossingDegrees(tonic: PitchClass, hand: Hand): number[] {
  const fingers = majorScaleFingering(tonic, hand, 1);
  return crossingIndices(fingers, hand).map((i) => (i % 7) + 1);
}

/**
 * True when the prescribed fingering never places the thumb on a black key.
 *
 * This is the constraint the standard fingerings are built to satisfy, so it
 * doubles as a self-check on the tables above.
 */
export function thumbAvoidsBlackKeys(startNote: MidiNote, hand: Hand, octaves = 1): boolean {
  const blackClasses = [1, 3, 6, 8, 10];
  return fingerMajorScale(startNote, hand, octaves).every(
    ({ note, finger }) => finger !== 1 || !blackClasses.includes(pitchClassOf(note))
  );
}
