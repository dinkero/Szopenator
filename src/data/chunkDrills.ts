/**
 * Chunk drill catalogue: one crossing, isolated and looped.
 *
 * A chunk drill is not a new kind of attempt. It is a `NoteTimeline` like any
 * other, scored by the same `scoreAttempt` with the same timing windows, so
 * everything the Scale Runner already does — the lane, the live scorer, the
 * evenness ribbon, the results card — applies unchanged. What differs is only
 * *what* is on the timeline: five or six notes around one thumb-under, repeated,
 * instead of a whole scale.
 *
 * Kept in its own module rather than folded into `drills.ts` because a chunk
 * instance is a different shape: it is addressed by crossing, not just by key
 * and hand, so two chunks can exist for the same mastery cell.
 *
 * Mastery deliberately reuses the parent scale's cell id. A chunk is practice
 * *for* the scale, not a separate skill to collect, and giving crossings their
 * own grid cells would inflate the mastery map with entries no player asked for.
 *
 * All content is generated from `core/theory` and `core/fingering`. Nothing here
 * is transcribed from the curriculum; the book is the reason the drill exists,
 * not a runtime dependency.
 */

import { keyContext, keyName } from '../core/theory/scale';
import { pitchClassOf, type PitchClass } from '../core/theory/pitch';
import {
  chunkSegments,
  describeChunk,
  DEFAULT_CHUNK_REPEATS,
  type ChunkDirection,
  type ChunkSegment,
  type Hand,
} from '../core/fingering';
// Imported by direct path rather than through the `core/exercise` barrel: a
// sibling change is in flight there, and this avoids touching its exports.
import { buildChunkTimeline, type ChunkTimeline } from '../core/exercise/chunkTimeline';
import type { Subdivision } from '../core/exercise/timeline';
import { cellId } from '../core/progression/mastery';

export const CHUNK_DRILL_ID = 'crossingChunk';

export const CHUNK_DRILL = {
  id: CHUNK_DRILL_ID,
  name: 'Crossing Chunk',
  summary: 'Loop one thumb-under until it is even. Small segment, full attention.',
} as const;

/**
 * Register the chunks are placed in.
 *
 * Middle C's octave, matching the Scale Runner, so a crossing drilled here is
 * the same crossing in the same place as in the full scale.
 */
export const CHUNK_BASE_NOTE = 60;

/** Repeat counts offered, shortest first. Four passes is the default. */
export const CHUNK_REPEAT_CHOICES: readonly number[] = [2, 4, 8, 16];

/** A fully specified chunk drill the player can start. */
export interface ChunkDrillInstance {
  readonly drillId: string;
  readonly tonic: PitchClass;
  readonly hand: Hand;
  readonly bpm: number;
  readonly subdivision: Subdivision;
  readonly direction: ChunkDirection;
  readonly repeats: number;
  /** 1-based scale degree the crossing lands on. */
  readonly degree: number;
  /** The chunk itself, with its prescribed fingering. */
  readonly segment: ChunkSegment;
  /**
   * Mastery cell this practice feeds — the parent scale's cell, deliberately.
   */
  readonly cellId: string;
  /** Display label, letter names only. Never notation. */
  readonly label: string;
  /** Coaching line describing the move. Never claims to see the finger. */
  readonly coaching: string;
}

/**
 * Label for a chunk drill.
 *
 * Names the key, the hand and the crossing note in the spelling of the key, so
 * an Eb major chunk reads `Ab`, never `G#`.
 */
export function describeChunkInstance(
  segment: ChunkSegment,
  tonic: PitchClass,
  bpm: number
): string {
  const key = keyContext(tonic, 'major');
  const handLabel = segment.hand === 'right' ? 'right hand' : 'left hand';
  const move = segment.kind === 'thumbUnder' ? 'thumb under' : 'finger over';
  return `${keyName(key)} major · ${handLabel} · ${move} on degree ${segment.degree} · ${bpm} bpm`;
}

/** Builds a chunk drill instance from a segment. */
export function makeChunkInstance(options: {
  segment: ChunkSegment;
  tonic: PitchClass;
  bpm: number;
  subdivision: Subdivision;
  repeats?: number;
}): ChunkDrillInstance {
  const tonic = pitchClassOf(options.tonic);
  const { segment } = options;

  return {
    drillId: CHUNK_DRILL_ID,
    tonic,
    hand: segment.hand,
    bpm: options.bpm,
    subdivision: options.subdivision,
    direction: segment.direction,
    repeats: options.repeats ?? DEFAULT_CHUNK_REPEATS,
    degree: segment.degree,
    segment,
    // The parent scale's cell: chunk work counts towards the scale it serves.
    cellId: cellId('scaleRunner', tonic, segment.hand),
    label: describeChunkInstance(segment, tonic, options.bpm),
    coaching: describeChunk(segment, keyContext(tonic, 'major')),
  };
}

/**
 * Every chunk drill available for a key and hand.
 *
 * Returns an empty array when the range holds no crossing, which a caller should
 * treat as "offer nothing here" rather than as an error.
 */
export function chunkInstancesFor(options: {
  tonic: PitchClass;
  hand: Hand;
  bpm: number;
  subdivision: Subdivision;
  direction?: ChunkDirection;
  octaves?: number;
  repeats?: number;
}): ChunkDrillInstance[] {
  const tonic = pitchClassOf(options.tonic);

  return chunkSegments({
    startNote: CHUNK_BASE_NOTE + tonic,
    hand: options.hand,
    octaves: options.octaves ?? 1,
    direction: options.direction ?? 'up',
  }).map((segment) =>
    makeChunkInstance({
      segment,
      tonic,
      bpm: options.bpm,
      subdivision: options.subdivision,
      // Spread rather than pass `undefined`: under exactOptionalPropertyTypes an
      // explicit undefined is not the same as an absent property.
      ...(options.repeats === undefined ? {} : { repeats: options.repeats }),
    })
  );
}

/** The playable timeline for a chunk instance. */
export function chunkTimelineFor(
  instance: ChunkDrillInstance,
  countOffBeats = 4
): ChunkTimeline {
  return buildChunkTimeline(instance.segment, {
    bpm: instance.bpm,
    subdivision: instance.subdivision,
    repeats: instance.repeats,
    countOffBeats,
  });
}

/**
 * Suggested tempo for chunk work on a scale.
 *
 * Deliberately slower than the player's best scale tempo. The whole point of
 * isolating a crossing is to play it *below* the speed at which it falls apart,
 * where there is time to notice what the hand is doing; drilling a crossing at
 * the tempo that already breaks it just rehearses the break. Two rungs down,
 * floored at the bottom of the ladder.
 */
export function suggestedChunkBpm(bestBpm: number, ladder: readonly number[]): number {
  const floor = ladder[0] ?? 60;
  if (bestBpm <= 0) return floor;

  const index = ladder.indexOf(bestBpm);
  if (index === -1) return Math.max(floor, bestBpm - 20);

  return ladder[Math.max(0, index - 2)] ?? floor;
}
