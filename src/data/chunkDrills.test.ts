import { describe, expect, it } from 'vitest';
import { TEMPO_LADDER } from '../core/exercise/timeline';
import { chunkSegments } from '../core/fingering';
import { scoreAttempt } from '../core/scoring/scoring';
import type { MidiEvent } from '../core/scoring/events';
import {
  CHUNK_BASE_NOTE,
  CHUNK_DRILL_ID,
  chunkInstancesFor,
  chunkTimelineFor,
  describeChunkInstance,
  makeChunkInstance,
  suggestedChunkBpm,
} from './chunkDrills';

const ALL_TONICS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const HANDS = ['right', 'left'] as const;

const base = { bpm: 70, subdivision: 'quarter' } as const;

describe('chunkInstancesFor', () => {
  it('offers one instance per crossing', () => {
    const instances = chunkInstancesFor({ tonic: 0, hand: 'right', ...base });
    expect(instances).toHaveLength(1);
    expect(instances[0]!.degree).toBe(4);
    expect(instances[0]!.drillId).toBe(CHUNK_DRILL_ID);
  });

  it('offers two instances in a black-key scale, which crosses twice', () => {
    for (const tonic of [1, 3, 6, 8, 10]) {
      for (const hand of HANDS) {
        expect(chunkInstancesFor({ tonic, hand, ...base })).toHaveLength(2);
      }
    }
  });

  it('covers every key and hand without throwing', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        const instances = chunkInstancesFor({ tonic, hand, ...base });
        expect(instances.length).toBeGreaterThan(0);
        for (const instance of instances) {
          expect(instance.segment.notes.length).toBeGreaterThan(1);
          expect(instance.tonic).toBe(tonic);
          expect(instance.hand).toBe(hand);
        }
      }
    }
  });

  it('places the chunk in the same register as the parent scale', () => {
    const [instance] = chunkInstancesFor({ tonic: 0, hand: 'right', ...base });
    const [segment] = chunkSegments({ startNote: CHUNK_BASE_NOTE, hand: 'right' });
    expect(instance!.segment.notes.map((n) => n.note)).toEqual(
      segment!.notes.map((n) => n.note)
    );
  });

  it('normalises an out-of-range tonic rather than producing a stray key', () => {
    const wrapped = chunkInstancesFor({ tonic: 12, hand: 'right', ...base });
    const plain = chunkInstancesFor({ tonic: 0, hand: 'right', ...base });
    expect(wrapped[0]!.tonic).toBe(0);
    expect(wrapped[0]!.label).toBe(plain[0]!.label);
  });

  it('drills the descending crossing when asked', () => {
    const [instance] = chunkInstancesFor({
      tonic: 0,
      hand: 'right',
      direction: 'down',
      ...base,
    });
    expect(instance!.direction).toBe('down');
    expect(instance!.segment.kind).toBe('fingerOver');

    const notes = instance!.segment.notes.map((n) => n.note);
    for (let i = 1; i < notes.length; i += 1) {
      expect(notes[i]!).toBeLessThan(notes[i - 1]!);
    }
  });
});

describe('mastery attribution', () => {
  it('credits the parent scale cell, not a cell of its own', () => {
    // Chunk work is practice *for* the scale. Giving crossings their own cells
    // would inflate the mastery grid with entries the player never chose.
    const [instance] = chunkInstancesFor({ tonic: 7, hand: 'left', ...base });
    expect(instance!.cellId).toBe('scaleRunner:7:left');
  });

  it('gives both crossings of a key the same cell', () => {
    const instances = chunkInstancesFor({ tonic: 3, hand: 'right', ...base });
    expect(instances).toHaveLength(2);
    expect(instances[0]!.cellId).toBe(instances[1]!.cellId);
  });
});

describe('labels and coaching copy', () => {
  it('names the key in letter names, with no notation', () => {
    const [instance] = chunkInstancesFor({ tonic: 0, hand: 'right', ...base });
    expect(instance!.label).toContain('C major');
    expect(instance!.label).toContain('right hand');
    expect(instance!.label).toContain('thumb under');
    expect(instance!.label).toContain('70 bpm');
  });

  it('spells flat keys with flats and never uses the Polish H', () => {
    for (const tonic of [1, 3, 8, 10]) {
      for (const hand of HANDS) {
        for (const instance of chunkInstancesFor({ tonic, hand, ...base })) {
          expect(instance.label).not.toContain('#');
          expect(instance.label).not.toMatch(/\bH\b/);
          expect(instance.coaching).not.toMatch(/\bH\b/);
        }
      }
    }
  });

  it('spells sharp keys with sharps', () => {
    for (const instance of chunkInstancesFor({ tonic: 6, hand: 'right', ...base })) {
      expect(instance.label).toContain('F# major');
      expect(instance.label).not.toMatch(/[A-G]b/);
    }
  });

  it('coaches without shaming and without claiming to see the finger', () => {
    for (const tonic of ALL_TONICS) {
      for (const hand of HANDS) {
        for (const instance of chunkInstancesFor({ tonic, hand, ...base })) {
          const copy = instance.coaching.toLowerCase();
          expect(copy).not.toContain('wrong');
          expect(copy).not.toContain('fail');
          expect(copy).not.toContain('bad');
          // Never asserts observation of the hand.
          expect(copy).not.toContain('we saw');
          expect(copy).not.toContain('detected');
          expect(instance.coaching.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('describes the hand and the move', () => {
    const right = chunkInstancesFor({ tonic: 0, hand: 'right', ...base })[0]!;
    const left = chunkInstancesFor({ tonic: 0, hand: 'left', ...base })[0]!;
    expect(right.coaching).toContain('Right hand');
    expect(left.coaching).toContain('Left hand');
  });

  it('labels a left-hand instance as a finger-over move where that is the case', () => {
    const [instance] = chunkInstancesFor({ tonic: 0, hand: 'left', ...base });
    expect(instance!.segment.kind).toBe('fingerOver');
    expect(instance!.label).toContain('finger over');
  });

  it('builds a label from a segment directly', () => {
    const [segment] = chunkSegments({ startNote: 60, hand: 'right' });
    expect(describeChunkInstance(segment!, 0, 90)).toContain('90 bpm');
  });
});

describe('makeChunkInstance', () => {
  it('defaults to four passes', () => {
    const [segment] = chunkSegments({ startNote: 60, hand: 'right' });
    const instance = makeChunkInstance({ segment: segment!, tonic: 0, ...base });
    expect(instance.repeats).toBe(4);
  });

  it('honours an explicit repeat count', () => {
    const [segment] = chunkSegments({ startNote: 60, hand: 'right' });
    const instance = makeChunkInstance({ segment: segment!, tonic: 0, repeats: 8, ...base });
    expect(instance.repeats).toBe(8);
  });
});

describe('chunkTimelineFor', () => {
  it('produces a timeline matching the instance repeats', () => {
    const [instance] = chunkInstancesFor({ tonic: 0, hand: 'right', repeats: 3, ...base });
    const chunk = chunkTimelineFor(instance!);

    expect(chunk.repeats).toBe(3);
    expect(chunk.timeline.notes).toHaveLength(instance!.segment.notes.length * 3);
    expect(chunk.timeline.spec.bpm).toBe(70);
    expect(chunk.timeline.spec.countOffBeats).toBe(4);
  });

  it('honours a shorter count-off', () => {
    const [instance] = chunkInstancesFor({ tonic: 0, hand: 'right', ...base });
    expect(chunkTimelineFor(instance!, 2).timeline.countOff).toHaveLength(2);
  });

  it('is scored by the ordinary scorer, like any other attempt', () => {
    const [instance] = chunkInstancesFor({ tonic: 0, hand: 'right', repeats: 2, ...base });
    const { timeline } = chunkTimelineFor(instance!);

    const events: MidiEvent[] = timeline.notes.map((note) => ({
      kind: 'noteOn' as const,
      note: note.note,
      velocity: 80,
      time: note.timeMs,
    }));

    const result = scoreAttempt(timeline, events);
    expect(result.accuracy).toBe(100);
    expect(result.grade).toBe('S');
    // Two passes means two crossings to report on.
    expect(result.hits.filter((h) => h.isCrossing)).toHaveLength(2);
  });
});

describe('suggestedChunkBpm', () => {
  it('starts at the bottom of the ladder for untouched material', () => {
    expect(suggestedChunkBpm(0, TEMPO_LADDER)).toBe(TEMPO_LADDER[0]);
  });

  it('sits two rungs below the best scale tempo', () => {
    // Isolating a crossing is meant to happen below the speed at which it falls
    // apart; drilling it at the breaking tempo just rehearses the break.
    expect(suggestedChunkBpm(100, TEMPO_LADDER)).toBe(80);
    expect(suggestedChunkBpm(120, TEMPO_LADDER)).toBe(100);
  });

  it('never drops below the bottom rung', () => {
    expect(suggestedChunkBpm(60, TEMPO_LADDER)).toBe(60);
    expect(suggestedChunkBpm(70, TEMPO_LADDER)).toBe(60);
  });

  it('handles an off-ladder tempo without throwing', () => {
    expect(suggestedChunkBpm(95, TEMPO_LADDER)).toBe(75);
    expect(suggestedChunkBpm(5, TEMPO_LADDER)).toBe(60);
  });
});
