/**
 * The calibration measurement end to end, without React or hardware.
 *
 * Companion to `drillLoop.test.ts`, and for the same reason: it proves the tap
 * test actually works on a Mac with no piano attached. A virtual keyboard press
 * travels through the real input bus, gets rebased onto the attempt clock, and
 * comes back out as an offset — measured on exactly the timeline scoring will
 * later apply it to.
 *
 * That last point is the one worth protecting. If the wizard measured against a
 * different clock than the scorer applies the result to, the number would be
 * precise, plausible, and wrong in a way nothing would ever surface.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  measureLatencyFromEvents,
  tapTestPlan,
} from '../core/calibration/latency';
import { buildTimeline, scaleExercise } from '../core/exercise/timeline';
import { scoreAttempt } from '../core/scoring/scoring';
import { InputBus } from '../midi/InputBus';
import { AttemptRecorder } from '../midi/recorder';
import { computeAttemptAnchor } from './timing';
import { CALIBRATION_BARS, CALIBRATION_BPM } from './useCalibration';

describe('tap-along calibration through the real input bus', () => {
  const plan = tapTestPlan({ bpm: CALIBRATION_BPM, bars: CALIBRATION_BARS });

  let clock: number;
  let bus: InputBus;
  let recorder: AttemptRecorder;

  beforeEach(() => {
    clock = 0;
    bus = new InputBus({ clock: () => clock });
    recorder = new AttemptRecorder(bus);
  });

  /** Taps every click at a fixed lateness, as a real player with latency would. */
  function tapAlong(offsetMs: number, wallClockOrigin = 0): void {
    for (const clickMs of plan.clickTimesMs) {
      clock = wallClockOrigin + clickMs + offsetMs;
      bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
      clock += 60;
      bus.publish({ kind: 'noteOff', note: 60, time: 0 }, 'virtual');
    }
  }

  it('uses the plan the wizard actually runs: 8 bars of quarters', () => {
    expect(CALIBRATION_BARS).toBe(8);
    expect(plan.clickTimesMs).toHaveLength(32);
  });

  it('recovers a known latency from captured bus events', () => {
    recorder.start();
    bus.startAttempt(0);

    tapAlong(38);

    recorder.stop();
    bus.endAttempt();

    const result = measureLatencyFromEvents(plan.clickTimesMs, recorder.captured());
    expect(result.offsetMs).toBeCloseTo(38, 6);
    expect(result.confidence).toBe('high');
  });

  it('measures correctly when the attempt starts at an arbitrary wall clock', () => {
    // The anchor is a real `performance.now()` value in the app, so the maths must
    // not depend on the attempt beginning at zero.
    recorder.start();
    bus.startAttempt(987_654);
    tapAlong(21, 987_654);
    recorder.stop();

    const result = measureLatencyFromEvents(plan.clickTimesMs, recorder.captured());
    expect(result.offsetMs).toBeCloseTo(21, 6);
  });

  it('anchors the click grid the same way the drill loop anchors a timeline', () => {
    // Both use computeAttemptAnchor with time zero at the start of the count-in,
    // which is what makes the measured offset applicable to scoring.
    const anchor = computeAttemptAnchor({
      firstNoteAudioTime: 10.5,
      audioNow: 10,
      performanceNow: 5_000,
      firstNoteOffsetMs: plan.firstClickMs,
    });

    expect(anchor.leadMs).toBeCloseTo(500, 6);
    expect(anchor.firstNoteWallClockMs).toBeCloseTo(5_500, 6);
    // Time zero sits one count-in before the first measured click.
    expect(anchor.attemptStartMs).toBeCloseTo(5_500 - plan.firstClickMs, 6);
  });

  it('ignores taps played during the unmeasured count-in', () => {
    recorder.start();
    bus.startAttempt(0);

    // A player warming up through the count-in bar.
    for (let beat = 0; beat < 4; beat += 1) {
      clock = beat * (60_000 / CALIBRATION_BPM);
      bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    }
    tapAlong(25);

    recorder.stop();
    const result = measureLatencyFromEvents(plan.clickTimesMs, recorder.captured());

    // The count-in taps belong to no measured click, so they land as unmatched
    // rather than dragging the mean.
    expect(result.offsetMs).toBeCloseTo(25, 6);
    expect(result.unmatchedTapCount).toBeGreaterThan(0);
  });

  it('refuses to measure when the player never touches a key', () => {
    recorder.start();
    bus.startAttempt(0);
    // Silence for the whole test.
    recorder.stop();

    const result = measureLatencyFromEvents(plan.clickTimesMs, recorder.captured());
    expect(result.offsetMs).toBeNull();
    expect(result.problem).toBe('noTaps');
  });

  it('ignores a held sustain pedal', () => {
    recorder.start();
    bus.startAttempt(0);

    clock = 0;
    bus.publish({ kind: 'sustain', down: true, time: 0 }, 'virtual');
    tapAlong(30);
    bus.publish({ kind: 'sustain', down: false, time: 0 }, 'virtual');

    recorder.stop();
    const result = measureLatencyFromEvents(plan.clickTimesMs, recorder.captured());
    expect(result.offsetMs).toBeCloseTo(30, 6);
  });

  it('produces an offset that actually corrects scoring', () => {
    // The point of the whole exercise: feed the measured offset back into
    // `scoreAttempt` and a consistently late player should grade as if on time.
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

    const latencyMs = 45;
    const events = timeline.notes.map((note) => ({
      kind: 'noteOn' as const,
      note: note.note,
      velocity: 80,
      time: note.timeMs + latencyMs,
    }));

    // Uncorrected, 45 ms is outside the "perfect" window of 35 ms.
    const uncorrected = scoreAttempt(timeline, events);
    expect(uncorrected.counts.perfect).toBe(0);

    // Corrected by the figure the calibration would have measured, it is exact.
    const corrected = scoreAttempt(timeline, events, {
      inputLatencyOffsetMs: latencyMs,
    });
    expect(corrected.counts.perfect).toBe(timeline.notes.length);
    expect(corrected.grade).toBe('S');
  });
});
