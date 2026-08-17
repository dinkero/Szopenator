/**
 * Latency calibration: the statistics behind the tap-along wizard.
 *
 * The player taps quarter notes with the click for eight bars. This module turns
 * that into a single number — `inputLatencyOffsetMs` — which scoring subtracts
 * from every played onset for the rest of the profile's life.
 *
 * That makes this one of the two or three most dangerous functions in the app.
 * A wrong offset does not crash anything and does not look wrong: it silently
 * shifts every timing window, re-grades every future attempt, and makes every
 * stored personal best incomparable with the ones that follow. There is no error
 * message and no obvious symptom, only a game that feels subtly unfair.
 *
 * Three design consequences follow:
 *
 *  1. **The result is allowed to say "I don't know".** `confidence: 'unusable'`
 *     with `offsetMs: null` is a first-class outcome, not an error path. It is
 *     always better to keep the existing offset than to store a guess.
 *  2. **Outliers are rejected before averaging, not after.** One sneeze, one
 *     double-tap or one missed bar would drag a plain mean by tens of
 *     milliseconds. Rejection uses the median and the MAD rather than the mean
 *     and the standard deviation, because those are exactly the statistics an
 *     outlier corrupts.
 *  3. **The reported figure is the MEAN SIGNED offset** of the surviving taps,
 *     as the plan specifies — a *signed* mean, since the whole point is to learn
 *     whether the player's notes arrive systematically late (positive) or early
 *     (negative). Taking absolute values here would produce a number that is
 *     always positive and always wrong.
 *
 * Pure module: no clock, no audio, no DOM. Onsets arrive as plain numbers on the
 * attempt timeline, exactly as `MidiEvent.time` is specified.
 */

import { noteOnEvents, type MidiEvent } from '../scoring/events';

/* -------------------------------------------------------------------------- */
/* Thresholds                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Taps that must survive outlier rejection before an answer is trusted.
 *
 * Eight bars of quarter notes is 32 taps. Requiring twelve leaves room for a
 * fumbled start and a couple of stray taps while still being a large enough
 * sample that the mean is not dominated by any one of them.
 */
export const MIN_USABLE_TAPS = 12;

/** Taps below which the result is `unusable` no matter how consistent they are. */
export const MIN_ACCEPTED_TAPS = 6;

/**
 * Widest deviation from an expected click still treated as an attempt at it.
 *
 * Half a beat at 60 bpm is 500 ms, so a tap further out than this is closer to
 * the neighbouring click than to this one and attributing it here would be a
 * coin toss. Kept generous because the calibration click runs at a slow tempo
 * on purpose.
 */
export const TAP_MATCH_WINDOW_MS = 250;

/**
 * Multiple of the MAD beyond which a tap is discarded.
 *
 * 3.0 is the conventional choice and corresponds to roughly 2 standard
 * deviations for normally distributed jitter, so ordinary human unsteadiness
 * survives while a genuine mistake does not.
 */
export const OUTLIER_MAD_MULTIPLIER = 3;

/**
 * Floor for the MAD-based rejection threshold, in milliseconds.
 *
 * A player who is unusually steady can produce a MAD of a millisecond or two,
 * and 3× that would throw away perfectly good taps for deviating by 5 ms. The
 * floor keeps rejection from becoming absurdly strict on good input.
 */
export const MIN_OUTLIER_THRESHOLD_MS = 12;

/**
 * Spread (MAD) above which the taps are too inconsistent to trust, in ms.
 *
 * Beyond this the player was not really tapping along — they were guessing — and
 * the mean of a guess is not a latency measurement.
 */
export const MAX_TRUSTED_MAD_MS = 55;

/** MAD below which the measurement is considered high confidence. */
export const HIGH_CONFIDENCE_MAD_MS = 25;

/**
 * Largest offset that will ever be stored, in milliseconds.
 *
 * A real round trip is tens of milliseconds. A measurement claiming 300 ms means
 * the player was tapping on the wrong beat, not that their hardware is
 * catastrophic — clamping silently would bake that mistake in, so it is refused
 * instead.
 */
export const MAX_PLAUSIBLE_OFFSET_MS = 200;

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * How much the result can be trusted.
 *
 * `unusable` always comes with a `null` offset. The UI must not have to infer
 * trustworthiness from the number itself.
 */
export type CalibrationConfidence = 'high' | 'fair' | 'unusable';

/** Why a calibration could not produce a trustworthy answer. */
export type CalibrationProblem =
  /** The player tapped nothing at all. */
  | 'noTaps'
  /** Some taps, but too few to average meaningfully. */
  | 'tooFewTaps'
  /** Taps landed nowhere near the clicks — likely the wrong beat entirely. */
  | 'noMatchedTaps'
  /** Taps were wildly inconsistent with each other. */
  | 'inconsistent'
  /** The mean offset is too large to be real latency. */
  | 'implausible';

export interface TapMeasurement {
  /** Index of the click this tap was attributed to, 0-based. */
  readonly clickIndex: number;
  readonly expectedMs: number;
  readonly playedMs: number;
  /** Signed error: negative is early, positive is late. */
  readonly deltaMs: number;
  /** False when outlier rejection discarded this tap. */
  readonly included: boolean;
}

export interface CalibrationResult {
  /**
   * The measured offset to store as `inputLatencyOffsetMs`, or `null` when no
   * trustworthy answer could be produced. Never a guess.
   */
  readonly offsetMs: number | null;
  readonly confidence: CalibrationConfidence;
  /** Set whenever `confidence` is `unusable`; `null` otherwise. */
  readonly problem: CalibrationProblem | null;

  /** Every tap that was attributed to a click, in click order. */
  readonly taps: readonly TapMeasurement[];
  /** Taps that survived outlier rejection. */
  readonly usedTapCount: number;
  /** Taps discarded as outliers. */
  readonly rejectedTapCount: number;
  /** Note-ons that could not be attributed to any click at all. */
  readonly unmatchedTapCount: number;
  /** Clicks the player did not tap. */
  readonly missedClickCount: number;

  /** Median signed error of the surviving taps. Robust companion to the mean. */
  readonly medianDeltaMs: number;
  /** Median absolute deviation of the surviving taps: the spread measure. */
  readonly madMs: number;
  /** Population standard deviation of the surviving taps, for display. */
  readonly stdevMs: number;
  /** True when every surviving tap was early; useful for the wizard's copy. */
  readonly allEarly: boolean;
  /** True when every surviving tap was late. */
  readonly allLate: boolean;
}

export interface CalibrationOptions {
  /** Widest deviation still attributed to a click. Defaults to 250 ms. */
  readonly matchWindowMs?: number;
  /** MAD multiplier for outlier rejection. Defaults to 3. */
  readonly outlierMultiplier?: number;
}

/* -------------------------------------------------------------------------- */
/* Statistics helpers                                                         */
/* -------------------------------------------------------------------------- */

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Median of a list. Returns 0 for empty input.
 *
 * Sorts a copy: mutating the caller's array would corrupt tap order, which the
 * result reports back to the UI.
 */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;

  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (lower === undefined || upper === undefined) return 0;
  return (lower + upper) / 2;
}

/**
 * Median absolute deviation: the median of the distances from the median.
 *
 * Used instead of the standard deviation because a single 400 ms mistake inflates
 * a standard deviation enough to hide itself inside the resulting threshold.
 * The MAD barely moves, so the mistake stays visible and gets rejected.
 */
export function medianAbsoluteDeviation(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const centre = median(values);
  return median(values.map((v) => Math.abs(v - centre)));
}

/** Population standard deviation. Zero for fewer than two values. */
function stdev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / values.length);
}

/* -------------------------------------------------------------------------- */
/* Expected click times                                                       */
/* -------------------------------------------------------------------------- */

export interface TapTestPlan {
  /** Absolute ms offsets of every click the player taps along with. */
  readonly clickTimesMs: readonly number[];
  readonly bpm: number;
  readonly bars: number;
  readonly beatsPerBar: number;
  /** Ms from attempt start to the first *measured* click. */
  readonly firstClickMs: number;
  /** Total length of the test, including the count-in. */
  readonly totalMs: number;
}

/**
 * Builds the click grid for a tap-along test.
 *
 * Onsets are computed as `first + index * beat` rather than accumulated, so
 * floating-point error cannot drift across eight bars — the same reasoning as in
 * the exercise timeline, and for the same reason: the last bar must be measured
 * as accurately as the first.
 *
 * A count-in is included and deliberately *not* measured. The first tap of any
 * test is the least reliable one the player will produce, and letting it into the
 * sample would bias the mean toward "late" on every calibration.
 */
export function tapTestPlan(options: {
  bpm: number;
  bars: number;
  beatsPerBar?: number;
  /** Unmeasured beats before measurement starts. Defaults to one bar. */
  countInBeats?: number;
}): TapTestPlan {
  const { bpm, bars } = options;
  if (bpm <= 0) throw new Error(`bpm must be positive, got ${bpm}`);
  if (bars <= 0 || !Number.isInteger(bars)) {
    throw new Error(`bars must be a positive integer, got ${bars}`);
  }

  const beatsPerBar = options.beatsPerBar ?? 4;
  const countInBeats = options.countInBeats ?? beatsPerBar;
  const msPerBeat = 60_000 / bpm;
  const firstClickMs = countInBeats * msPerBeat;
  const beats = bars * beatsPerBar;

  const clickTimesMs = Array.from({ length: beats }, (_, i) => firstClickMs + i * msPerBeat);

  return {
    clickTimesMs,
    bpm,
    bars,
    beatsPerBar,
    firstClickMs,
    // One extra beat of tail so the final tap has room to land late.
    totalMs: firstClickMs + beats * msPerBeat,
  };
}

/* -------------------------------------------------------------------------- */
/* Measurement                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Attributes taps to clicks, one tap per click.
 *
 * Greedy over clicks in time order, taking the nearest unclaimed tap within the
 * match window — the same shape as the scoring matcher, and deliberately so:
 * each tap can satisfy at most one click, which is what makes a double-tap show
 * up as one measurement plus one unmatched extra rather than as two votes for
 * the same click.
 *
 * Pitch is ignored. The tap test asks the player to play quarter notes, not a
 * specific note, so which key they used carries no information.
 */
export function matchTaps(
  clickTimesMs: readonly number[],
  onsetsMs: readonly number[],
  options: CalibrationOptions = {}
): { taps: TapMeasurement[]; unmatchedCount: number } {
  const window = options.matchWindowMs ?? TAP_MATCH_WINDOW_MS;

  const candidates = [...onsetsMs]
    .sort((a, b) => a - b)
    .map((time) => ({ time, claimed: false }));

  const taps: TapMeasurement[] = [];

  clickTimesMs.forEach((expectedMs, clickIndex) => {
    let best: (typeof candidates)[number] | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const candidate of candidates) {
      if (candidate.claimed) continue;
      const distance = Math.abs(candidate.time - expectedMs);
      if (distance <= window && distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }

    if (best === undefined) return;

    best.claimed = true;
    taps.push({
      clickIndex,
      expectedMs,
      playedMs: best.time,
      deltaMs: best.time - expectedMs,
      // Rejection happens in a second pass, once the whole distribution is known.
      included: true,
    });
  });

  return { taps, unmatchedCount: candidates.filter((c) => !c.claimed).length };
}

/** A calibration that produced no trustworthy answer. */
function unusable(
  problem: CalibrationProblem,
  partial: Partial<CalibrationResult> = {}
): CalibrationResult {
  return {
    offsetMs: null,
    confidence: 'unusable',
    problem,
    taps: [],
    usedTapCount: 0,
    rejectedTapCount: 0,
    unmatchedTapCount: 0,
    missedClickCount: 0,
    medianDeltaMs: 0,
    madMs: 0,
    stdevMs: 0,
    allEarly: false,
    allLate: false,
    ...partial,
  };
}

/**
 * Measures input latency from a tap-along test.
 *
 * `onsetsMs` are the player's note onsets on the same timeline as
 * `clickTimesMs`. No latency correction is applied on the way in — measuring the
 * offset is the entire point, so applying an existing one would fold the old
 * measurement into the new one.
 */
export function measureLatencyFromTaps(
  clickTimesMs: readonly number[],
  onsetsMs: readonly number[],
  options: CalibrationOptions = {}
): CalibrationResult {
  if (clickTimesMs.length === 0) {
    throw new Error('A tap test needs at least one expected click');
  }

  if (onsetsMs.length === 0) {
    // The player tapped nothing. Not an error, and emphatically not an offset of
    // zero: zero is a *measurement*, and no measurement was made.
    return unusable('noTaps', { missedClickCount: clickTimesMs.length });
  }

  const { taps, unmatchedCount } = matchTaps(clickTimesMs, onsetsMs, options);

  if (taps.length === 0) {
    return unusable('noMatchedTaps', {
      unmatchedTapCount: unmatchedCount,
      missedClickCount: clickTimesMs.length,
    });
  }

  const deltas = taps.map((t) => t.deltaMs);

  // Robust centre and spread first, so rejection is not steered by the very
  // outliers it is meant to remove.
  const centre = median(deltas);
  const spread = medianAbsoluteDeviation(deltas);
  const multiplier = options.outlierMultiplier ?? OUTLIER_MAD_MULTIPLIER;
  const threshold = Math.max(MIN_OUTLIER_THRESHOLD_MS, spread * multiplier);

  const marked: TapMeasurement[] = taps.map((tap) => ({
    ...tap,
    included: Math.abs(tap.deltaMs - centre) <= threshold,
  }));

  const kept = marked.filter((t) => t.included);
  const keptDeltas = kept.map((t) => t.deltaMs);

  const base = {
    taps: marked,
    usedTapCount: kept.length,
    rejectedTapCount: marked.length - kept.length,
    unmatchedTapCount: unmatchedCount,
    missedClickCount: clickTimesMs.length - marked.length,
    medianDeltaMs: median(keptDeltas),
    madMs: medianAbsoluteDeviation(keptDeltas),
    stdevMs: stdev(keptDeltas),
    allEarly: keptDeltas.length > 0 && keptDeltas.every((d) => d < 0),
    allLate: keptDeltas.length > 0 && keptDeltas.every((d) => d > 0),
  };

  if (kept.length < MIN_ACCEPTED_TAPS) {
    return unusable('tooFewTaps', base);
  }

  // Spread is checked on the surviving taps: if they still disagree this much
  // after rejection, the disagreement is the player's timing, not a stray tap,
  // and averaging it would dress a guess up as a measurement.
  if (base.madMs > MAX_TRUSTED_MAD_MS) {
    return unusable('inconsistent', base);
  }

  // The plan's figure: the mean *signed* offset of the surviving taps.
  const offsetMs = mean(keptDeltas);

  if (Math.abs(offsetMs) > MAX_PLAUSIBLE_OFFSET_MS) {
    return unusable('implausible', base);
  }

  return {
    ...base,
    offsetMs,
    // "Fair" is an honest hedge: enough taps to average, but either fewer than a
    // full test or steady enough only within a loose margin.
    confidence:
      kept.length >= MIN_USABLE_TAPS && base.madMs <= HIGH_CONFIDENCE_MAD_MS ? 'high' : 'fair',
    problem: null,
  };
}

/**
 * Convenience wrapper over a raw `MidiEvent` stream.
 *
 * Note-offs and sustain events are dropped: the pedal affects release, not
 * attack, and only onsets carry timing information.
 */
export function measureLatencyFromEvents(
  clickTimesMs: readonly number[],
  events: readonly MidiEvent[],
  options: CalibrationOptions = {}
): CalibrationResult {
  return measureLatencyFromTaps(
    clickTimesMs,
    noteOnEvents(events).map((e) => e.time),
    options
  );
}

/* -------------------------------------------------------------------------- */
/* Verdicts                                                                   */
/* -------------------------------------------------------------------------- */

/** Which sound mode the measurement actually supports. */
export type RecommendedSoundMode = 'hybrid' | 'appVoiced';

export interface CalibrationVerdict {
  /** One-line plain-language summary for the wizard's final step. */
  readonly headline: string;
  /** A concrete next action, in the coaching voice. */
  readonly detail: string;
  /**
   * What to actually recommend. Hybrid whenever the numbers do not clearly
   * support app-voiced playing — including when they could not be measured.
   */
  readonly recommended: RecommendedSoundMode;
  /** True when the offset is safe to store. */
  readonly canStore: boolean;
}

/**
 * Round-trip latency above which app-voiced mode will feel mushy.
 *
 * The plan's own examples set the scale: ~14 ms feels tight, ~48 ms does not.
 */
export const APP_VOICED_LATENCY_CEILING_MS = 25;

/**
 * Turns a result into copy for the wizard.
 *
 * The copy rules apply here as much as anywhere: never "wrong", always a next
 * step. A failed calibration is a coaching moment ("give it another go, tap
 * right on the click"), not a rejection — and it never blames the player's
 * playing for what may be their audio interface.
 *
 * `outputLatencyMs` is the browser-reported output figure from step 1, used to
 * explain a large measured offset rather than to alter it.
 */
export function calibrationVerdict(
  result: CalibrationResult,
  outputLatencyMs = 0
): CalibrationVerdict {
  if (result.offsetMs === null) {
    return {
      headline: unusableHeadline(result),
      detail: unusableDetail(result),
      // No measurement means no basis for app-voiced mode. Hybrid is the safe
      // recommendation and costs the player nothing.
      recommended: 'hybrid',
      canStore: false,
    };
  }

  const offset = result.offsetMs;
  const rounded = Math.round(Math.abs(offset));
  const direction = offset >= 0 ? 'behind' : 'ahead of';
  const hedge = result.confidence === 'fair' ? ' Roughly, anyway — ' : ' ';

  // The round trip the player would feel in app-voiced mode is their input
  // offset plus the output buffer they were already told about in step 1.
  const roundTrip = Math.abs(offset) + outputLatencyMs;
  const tight = roundTrip <= APP_VOICED_LATENCY_CEILING_MS;

  const headline =
    rounded <= 10
      ? `~${rounded} ms — that is tight. Your timing is already honest.`
      : `~${rounded} ms ${direction} the click — measured and accounted for.`;

  const detail = tight
    ? `${hedge.trim()} Scoring now subtracts ${Math.round(offset)} ms from every note, so your grades reflect your playing rather than your cables. At about ${Math.round(roundTrip)} ms round trip you could let Szopenator voice your notes if you want to.`
    : `${hedge.trim()} Scoring now subtracts ${Math.round(offset)} ms from every note, so your grades are fair. About ${Math.round(roundTrip)} ms round trip is enough to feel mushy though — keep your piano's own sound on and let it voice your playing.`;

  return {
    headline,
    detail: detail.trim(),
    recommended: tight ? 'appVoiced' : 'hybrid',
    canStore: true,
  };
}

function unusableHeadline(result: CalibrationResult): string {
  switch (result.problem) {
    case 'noTaps':
      return 'No taps landed — nothing to measure yet.';
    case 'tooFewTaps':
      return 'Not quite enough taps to be sure.';
    case 'noMatchedTaps':
      return 'Those taps were not near the click.';
    case 'inconsistent':
      return 'Your taps were spread too wide to measure.';
    case 'implausible':
      return 'That reads as most of a beat — probably the wrong beat.';
    case null:
      return 'That run could not be measured.';
  }
}

function unusableDetail(result: CalibrationResult): string {
  switch (result.problem) {
    case 'noTaps':
      return 'Check your piano is connected, or use the on-screen keys, and play one note on every click. Nothing has been changed.';
    case 'tooFewTaps':
      return `Only ${result.usedTapCount} clean taps came through, and a trustworthy figure needs about ${MIN_USABLE_TAPS}. Give it another go and keep tapping right through to the end — your existing setting is untouched.`;
    case 'noMatchedTaps':
      return 'Play one note exactly with each click, on the beat rather than between them. Your existing setting is untouched.';
    case 'inconsistent':
      return 'That is a tempo thing, not a latency thing — the click is slow on purpose, so settle into it and try once more. Guessing an offset from this would skew every score you play from here, so nothing has been changed.';
    case 'implausible':
      return 'Tap with the click you hear rather than the one after it. Storing this would quietly re-grade every future attempt, so nothing has been changed.';
    case null:
      return 'Nothing has been changed. Try the test again.';
  }
}
