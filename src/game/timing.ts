/**
 * Conversion between the audio clock and the input clock.
 *
 * This is the single most delicate piece of arithmetic in the app, so it lives
 * here as a pure function rather than inline in the drill hook.
 *
 * Two independent clocks are in play:
 *
 *  - **The audio clock** (`AudioContext.currentTime`, seconds). The metronome
 *    schedules on it, because that is the only way to get a sample-accurate
 *    click; a `setTimeout` click jitters by tens of milliseconds, which is the
 *    same order as the entire "perfect" timing window.
 *  - **The input clock** (`performance.now()`, milliseconds). Web MIDI stamps
 *    events on it, and the falling-note lane animates against it.
 *
 * Both advance in real time, so the offset between them is stable and a single
 * reading of each is enough to convert. Getting this wrong does not crash
 * anything — it silently shifts every note's timing, which would make the game
 * feel unfair in a way that is very hard to diagnose.
 */

export interface AttemptAnchorInput {
  /** Audio-context time of the first *note*, i.e. after the count-off, in seconds. */
  readonly firstNoteAudioTime: number;
  /** Audio-context time read right now, in seconds. */
  readonly audioNow: number;
  /** `performance.now()` read right now, in milliseconds. */
  readonly performanceNow: number;
  /**
   * Timeline offset of the first note from the start of the attempt, in ms.
   * This is the count-off length.
   */
  readonly firstNoteOffsetMs: number;
}

export interface AttemptAnchor {
  /**
   * `performance.now()` value corresponding to attempt time zero — the start of
   * the count-off, which is what timeline offsets are measured from.
   */
  readonly attemptStartMs: number;
  /** Milliseconds from now until the first note is due. */
  readonly leadMs: number;
  /** `performance.now()` value at which the first note is due. */
  readonly firstNoteWallClockMs: number;
}

/**
 * Anchors an attempt to the audio clock.
 *
 * The returned `attemptStartMs` is handed to `InputBus.startAttempt`, which
 * means every event the scorer sees is measured from the same instant the
 * metronome counted in from. The lane reads the same origin, so what the player
 * sees, hears and is graded against cannot drift apart.
 */
export function computeAttemptAnchor(input: AttemptAnchorInput): AttemptAnchor {
  // Seconds to milliseconds, once, here.
  const leadMs = (input.firstNoteAudioTime - input.audioNow) * 1000;
  const firstNoteWallClockMs = input.performanceNow + leadMs;

  return {
    // Time zero sits one count-off *before* the first note.
    attemptStartMs: firstNoteWallClockMs - input.firstNoteOffsetMs,
    leadMs,
    firstNoteWallClockMs,
  };
}

/**
 * Beats to click through the body of a drill, after the count-off.
 *
 * Rounded up so the final note always has a click under it; a drill that goes
 * silent on its last beat feels like a bug even though nothing is wrong.
 */
export function drillBeatCount(totalMs: number, firstNoteMs: number, msPerBeat: number): number {
  if (msPerBeat <= 0) return 0;
  return Math.max(0, Math.ceil((totalMs - firstNoteMs) / msPerBeat));
}
