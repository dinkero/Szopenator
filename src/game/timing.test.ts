import { describe, expect, it } from 'vitest';
import { buildTimeline, scaleExercise } from '../core/exercise/timeline';
import { computeAttemptAnchor, drillBeatCount } from './timing';

describe('computeAttemptAnchor', () => {
  it('converts the audio-clock lead into milliseconds', () => {
    const anchor = computeAttemptAnchor({
      firstNoteAudioTime: 12.5,
      audioNow: 10.0,
      performanceNow: 5_000,
      firstNoteOffsetMs: 0,
    });

    // 2.5 seconds of audio-clock lead is 2500 ms.
    expect(anchor.leadMs).toBe(2500);
    expect(anchor.firstNoteWallClockMs).toBe(7_500);
  });

  it('places attempt zero one count-off before the first note', () => {
    // Timeline offsets are measured from the start of the count-off, so the
    // anchor has to sit there, not on the first note.
    const anchor = computeAttemptAnchor({
      firstNoteAudioTime: 14.0,
      audioNow: 10.0,
      performanceNow: 1_000,
      firstNoteOffsetMs: 4_000,
    });

    expect(anchor.firstNoteWallClockMs).toBe(5_000);
    expect(anchor.attemptStartMs).toBe(1_000);
  });

  it('makes the first note land exactly on its timeline offset', () => {
    // The property that actually matters: elapsed time at the first note must
    // equal the timeline's own firstNoteMs, or every note is graded shifted.
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 80,
        subdivision: 'quarter',
        countOffBeats: 4,
      })
    );

    const anchor = computeAttemptAnchor({
      firstNoteAudioTime: 13.2,
      audioNow: 10.1,
      performanceNow: 42_000,
      firstNoteOffsetMs: timeline.firstNoteMs,
    });

    const elapsedAtFirstNote = anchor.firstNoteWallClockMs - anchor.attemptStartMs;
    expect(elapsedAtFirstNote).toBeCloseTo(timeline.firstNoteMs, 6);
  });

  it('handles a count-off that has already begun', () => {
    // A negative lead means the first note is already due; the anchor must
    // still be internally consistent rather than clamped.
    const anchor = computeAttemptAnchor({
      firstNoteAudioTime: 10.0,
      audioNow: 10.5,
      performanceNow: 1_000,
      firstNoteOffsetMs: 2_000,
    });

    expect(anchor.leadMs).toBe(-500);
    expect(anchor.firstNoteWallClockMs - anchor.attemptStartMs).toBe(2_000);
  });

  it('is unaffected by the absolute value of either clock', () => {
    // The two clocks have unrelated origins; only their deltas matter.
    const a = computeAttemptAnchor({
      firstNoteAudioTime: 3.0,
      audioNow: 1.0,
      performanceNow: 0,
      firstNoteOffsetMs: 1_000,
    });
    const b = computeAttemptAnchor({
      firstNoteAudioTime: 9_003.0,
      audioNow: 9_001.0,
      performanceNow: 0,
      firstNoteOffsetMs: 1_000,
    });

    expect(a.leadMs).toBe(b.leadMs);
    expect(a.attemptStartMs).toBe(b.attemptStartMs);
  });

  it('keeps a zero-count-off drill anchored on its first note', () => {
    const anchor = computeAttemptAnchor({
      firstNoteAudioTime: 11.0,
      audioNow: 10.0,
      performanceNow: 500,
      firstNoteOffsetMs: 0,
    });
    expect(anchor.attemptStartMs).toBe(anchor.firstNoteWallClockMs);
  });
});

describe('drillBeatCount', () => {
  it('counts the beats after the count-off', () => {
    // 8 seconds of drill at 1000 ms per beat.
    expect(drillBeatCount(12_000, 4_000, 1_000)).toBe(8);
  });

  it('rounds up so the last note still gets a click', () => {
    // Going silent on the final beat reads as a bug even when nothing is wrong.
    expect(drillBeatCount(12_500, 4_000, 1_000)).toBe(9);
  });

  it('returns zero for a drill with no body', () => {
    expect(drillBeatCount(4_000, 4_000, 1_000)).toBe(0);
  });

  it('never returns a negative count', () => {
    expect(drillBeatCount(1_000, 4_000, 1_000)).toBe(0);
  });

  it('guards against a non-positive beat length', () => {
    expect(drillBeatCount(12_000, 4_000, 0)).toBe(0);
  });

  it('covers a real timeline end to end', () => {
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 60,
        subdivision: 'quarter',
        direction: 'upDown',
        countOffBeats: 4,
      })
    );

    const beats = drillBeatCount(timeline.totalMs, timeline.firstNoteMs, timeline.msPerBeat);
    // 15 quarter notes at 60 bpm is 15 beats of drill body.
    expect(beats).toBe(15);
  });
});
