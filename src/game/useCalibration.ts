/**
 * The tap-along test: a thin shell over `core/calibration`.
 *
 * All of the judgement lives in the pure layer. This hook only does the four
 * impure things the measurement needs:
 *
 *  1. start audio inside the user's click,
 *  2. schedule the click on the audio clock,
 *  3. anchor the attempt so onsets are measured from the same instant the click
 *     was counted from,
 *  4. collect note-on times off the input bus.
 *
 * It then hands plain numbers to `measureLatencyFromEvents` and reports whatever
 * comes back — including "this could not be measured", which it must never
 * paper over.
 *
 * The timing anchor is the same `computeAttemptAnchor` the drill loop uses, and
 * that is the point: the calibration measures the offset on exactly the timeline
 * scoring will later apply it to. Measuring against a different clock would
 * produce a number that is precise and useless.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  calibrationVerdict,
  measureLatencyFromEvents,
  tapTestPlan,
  type CalibrationResult,
  type CalibrationVerdict,
} from '../core/calibration/latency';
import type { MidiEvent } from '../core/scoring/events';
import { getServices } from './services';
import { computeAttemptAnchor } from './timing';

/**
 * Tempo of the tap test, in bpm.
 *
 * Slow on purpose. The measurement wants the player's *reaction* to a click, not
 * their ability to keep up with one; at a comfortable tempo the spread of taps is
 * dominated by latency rather than by effort, which is exactly what makes the
 * mean meaningful.
 */
export const CALIBRATION_BPM = 80;

/** Bars of quarter notes the player taps along with, per the plan. */
export const CALIBRATION_BARS = 8;

export type CalibrationPhase = 'idle' | 'counting' | 'tapping' | 'done';

export interface CalibrationSession {
  readonly phase: CalibrationPhase;
  /** Taps registered so far, for live reassurance that input is arriving. */
  readonly tapCount: number;
  /** Count-in beat currently sounding, 1-based. 0 when not counting in. */
  readonly countInBeat: number;
  /** Clicks elapsed out of the total, for a progress bar. */
  readonly progress: number;
  readonly result: CalibrationResult | null;
  readonly verdict: CalibrationVerdict | null;
  /** Output latency measured in step 1, folded into the verdict's round trip. */
  readonly outputLatencyMs: number;

  start: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
}

/**
 * Runs the tap-along test.
 *
 * `onMeasured` fires only with a trustworthy offset. A `null` result never calls
 * it, so a caller cannot accidentally store a garbage number by wiring up the
 * happy path and forgetting the rest.
 */
export function useCalibration(onMeasured?: (offsetMs: number) => void): CalibrationSession {
  const services = getServices();

  const [phase, setPhase] = useState<CalibrationPhase>('idle');
  const [tapCount, setTapCount] = useState(0);
  const [countInBeat, setCountInBeat] = useState(0);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<CalibrationResult | null>(null);
  const [verdict, setVerdict] = useState<CalibrationVerdict | null>(null);
  const [outputLatencyMs, setOutputLatencyMs] = useState(0);

  // Timing state lives in refs: a tap must be recorded from the bus handler
  // without waiting for a render, exactly as in the drill loop.
  const phaseRef = useRef<CalibrationPhase>('idle');
  const eventsRef = useRef<MidiEvent[]>([]);
  const clickTimesRef = useRef<readonly number[]>([]);
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onMeasuredRef = useRef(onMeasured);

  // Synced in an effect, never during render: a discarded concurrent render must
  // not publish a callback that was never committed.
  useEffect(() => {
    onMeasuredRef.current = onMeasured;
  }, [onMeasured]);

  const changePhase = useCallback((next: CalibrationPhase): void => {
    // Set outside render, where mutating a ref is legitimate, so the bus handler
    // never drops the first tap after the count-in.
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearTimers = useCallback((): void => {
    if (finishTimerRef.current !== null) {
      clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }
    if (progressTimerRef.current !== null) {
      clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  }, []);

  /* ---------------------------------------------------------------------- */
  /* Tap capture                                                             */
  /* ---------------------------------------------------------------------- */

  useEffect(() => {
    const { bus } = services;

    const unsubscribe = bus.subscribe(({ event }) => {
      // Captured during the count-in as well as the measured bars. The matcher
      // ignores taps that belong to no measured click, and keeping them means a
      // player who starts early is not silently penalised for it.
      if (phaseRef.current !== 'counting' && phaseRef.current !== 'tapping') return;
      if (event.kind !== 'noteOn') return;

      eventsRef.current.push(event);
      setTapCount(eventsRef.current.length);
    });

    return unsubscribe;
  }, [services]);

  /* ---------------------------------------------------------------------- */
  /* Completion                                                              */
  /* ---------------------------------------------------------------------- */

  const finish = useCallback((): void => {
    const { bus, metronome } = services;

    clearTimers();
    metronome.stop();
    bus.endAttempt();

    const measured = measureLatencyFromEvents(clickTimesRef.current, eventsRef.current);
    const spoken = calibrationVerdict(measured, outputLatencyMs);

    setResult(measured);
    setVerdict(spoken);
    setProgress(1);
    changePhase('done');

    // Only a trustworthy measurement is offered to the caller. An unusable run
    // leaves the stored offset exactly as it was.
    if (measured.offsetMs !== null && spoken.canStore) {
      onMeasuredRef.current?.(measured.offsetMs);
    }
  }, [services, changePhase, clearTimers, outputLatencyMs]);

  /* ---------------------------------------------------------------------- */
  /* Transport                                                               */
  /* ---------------------------------------------------------------------- */

  const start = useCallback(async () => {
    const { audio, metronome, bus } = services;

    // Must be awaited inside the user gesture that started the test.
    await audio.start();
    audio.setBpm(CALIBRATION_BPM);

    // The click is the reference signal, so it plays regardless of the player's
    // metronome preference — measuring against a silent click is impossible.
    metronome.setEnabled(true);

    const report = audio.latency();
    setOutputLatencyMs(report.totalMs);

    const plan = tapTestPlan({ bpm: CALIBRATION_BPM, bars: CALIBRATION_BARS });
    clickTimesRef.current = plan.clickTimesMs;

    eventsRef.current = [];
    setTapCount(0);
    setResult(null);
    setVerdict(null);
    setProgress(0);
    setCountInBeat(0);
    changePhase('counting');

    // One unmeasured bar of count-in, then the measured bars. The first tap of
    // any test is the least reliable one a player produces, so it is deliberately
    // outside the measured window.
    const countIn = metronome.scheduleCountOff({
      beats: plan.beatsPerBar,
      bpm: CALIBRATION_BPM,
      onBeat: (beat) => {
        setCountInBeat(beat);
      },
    });

    const anchor = computeAttemptAnchor({
      firstNoteAudioTime: countIn.firstNoteTime,
      audioNow: audio.now(),
      performanceNow: performance.now(),
      firstNoteOffsetMs: plan.firstClickMs,
    });

    // Time zero is the start of the count-in, which is what the plan's click
    // offsets are measured from — the same convention as the drill timeline.
    bus.startAttempt(anchor.attemptStartMs);

    metronome.scheduleBeats(
      countIn.firstNoteTime,
      CALIBRATION_BPM,
      plan.bars * plan.beatsPerBar,
      plan.beatsPerBar
    );

    const leadMs = Math.max(0, anchor.leadMs);
    window.setTimeout(() => {
      if (phaseRef.current !== 'counting') return;
      changePhase('tapping');
      setCountInBeat(0);
    }, leadMs);

    const measuredMs = plan.totalMs - plan.firstClickMs;

    progressTimerRef.current = setInterval(() => {
      const elapsed = performance.now() - anchor.firstNoteWallClockMs;
      setProgress(Math.min(1, Math.max(0, elapsed / measuredMs)));
    }, 100);

    // A tail so the final tap has room to land late, matching the match window.
    finishTimerRef.current = setTimeout(
      () => {
        finish();
      },
      leadMs + measuredMs + 400
    );
  }, [services, changePhase, finish]);

  const cancel = useCallback((): void => {
    const { bus, metronome, audio } = services;

    clearTimers();
    metronome.stop();
    audio.stopTransport();
    bus.endAttempt();

    eventsRef.current = [];
    clickTimesRef.current = [];
    setTapCount(0);
    setCountInBeat(0);
    setProgress(0);
    // A cancelled run measured nothing, so it must not leave a stale verdict on
    // screen that the player could mistake for a result.
    setResult(null);
    setVerdict(null);
    changePhase('idle');
  }, [services, changePhase, clearTimers]);

  const reset = useCallback((): void => {
    setResult(null);
    setVerdict(null);
    setTapCount(0);
    setProgress(0);
    changePhase('idle');
  }, [changePhase]);

  /**
   * Tears down cleanly if the wizard closes mid-test.
   *
   * The hook owns this rather than the component, and it deliberately touches no
   * React state: the click must stop and the attempt must end even though the
   * tree is going away, and setting state on the way out would be both pointless
   * and a cascading-render hazard.
   */
  useEffect(() => {
    const { bus, metronome } = services;
    return () => {
      clearTimers();
      metronome.stop();
      bus.endAttempt();
    };
  }, [services, clearTimers]);

  return {
    phase,
    tapCount,
    countInBeat,
    progress,
    result,
    verdict,
    outputLatencyMs,
    start,
    cancel,
    reset,
  };
}
