/**
 * Where each piano key sits, horizontally, as a fraction of the diagram width.
 *
 * This exists because two surfaces have to agree on it exactly: the 88-key
 * diagram and the note highway directly above it. The player reads a falling
 * block's pitch by dropping a vertical line onto the key beneath it, so if the
 * two disagree by even a few pixels on the black keys, the app's entire
 * substitute for staff notation is subtly lying.
 *
 * They *did* disagree until this module existed. The diagram placed a black key
 * off-centre in its white-key slot, matching a real instrument; the lane centred
 * it on the boundary between two whites. Both were defensible in isolation and
 * the pair was wrong. One formula, used by both, is the only arrangement that
 * cannot drift.
 *
 * Fractions rather than pixels or percentages: the diagram wants percentages,
 * the canvas wants pixels, and neither should have to know what the other
 * needed.
 */

import { isBlackKey, pitchClassOf, type MidiNote } from '../../core/theory/pitch';

/**
 * Horizontal offset of each black key within its white-key slot, as a fraction
 * of a white key's width. Taken from real keyboard proportions: the C# sits
 * closer to C than D# does to D.
 */
const BLACK_KEY_OFFSETS: Readonly<Record<number, number>> = {
  1: 0.62, // C#
  3: 0.78, // D#
  6: 0.6, // F#
  8: 0.72, // G#
  10: 0.84, // A#
};

/** Fallback for the impossible pitch class, so the map lookup is total. */
const BLACK_KEY_OFFSET_FALLBACK = 0.7;

/** A black key's width, as a fraction of a white key's. */
const BLACK_KEY_WIDTH_RATIO = 0.58;

/** A key's horizontal extent, as fractions of the whole diagram width. */
export interface KeySpan {
  /** Left edge, 0 at the left of the diagram, 1 at the right. */
  readonly left: number;
  readonly width: number;
}

export function countWhiteKeys(from: MidiNote, to: MidiNote): number {
  let count = 0;
  for (let note = from; note <= to; note += 1) {
    if (!isBlackKey(note)) count += 1;
  }
  return count;
}

export function whiteKeysBefore(from: MidiNote, target: MidiNote): number {
  let count = 0;
  for (let note = from; note < target; note += 1) {
    if (!isBlackKey(note)) count += 1;
  }
  return count;
}

/**
 * True when a black key's anchoring white key is inside the drawn range.
 *
 * A range starting on a black key leaves that key with nothing to hang off. The
 * diagram omits it — drawing a black key with no white key under it is a
 * picture of an instrument that does not exist. The lane cannot omit anything,
 * because that note might be one the player has to play, so it accepts the
 * degenerate placement `keySpan` returns rather than dropping the block.
 */
export function hasWhiteAnchor(note: MidiNote, from: MidiNote): boolean {
  return !isBlackKey(note) || note - 1 >= from;
}

/**
 * The horizontal span of one key.
 *
 * `whiteCount` is passed in rather than derived because every caller is already
 * iterating a range and has it; recomputing it per key would make laying out 88
 * keys quadratic for no reason.
 */
export function keySpan(note: MidiNote, from: MidiNote, whiteCount: number): KeySpan {
  const whiteWidth = 1 / Math.max(1, whiteCount);

  if (!isBlackKey(note)) {
    return { left: whiteKeysBefore(from, note) * whiteWidth, width: whiteWidth };
  }

  // A black key belongs to the white key below it, offset within its slot.
  const anchor = whiteKeysBefore(from, note - 1);
  const offset = BLACK_KEY_OFFSETS[pitchClassOf(note)] ?? BLACK_KEY_OFFSET_FALLBACK;

  return {
    left: (anchor + offset) * whiteWidth,
    width: whiteWidth * BLACK_KEY_WIDTH_RATIO,
  };
}
