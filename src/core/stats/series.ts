/**
 * Numeric series maths for the charts.
 *
 * Everything a hand-rolled SVG chart needs that is not geometry: means, rolling
 * averages, trends and extents. Kept separate from the geometry so the numbers
 * can be tested without reference to pixels, and so a chart redesign cannot
 * quietly change what a line means.
 *
 * The recurring decision in this file is how to treat sparse data. A player with
 * two attempts in a key must not be shown a confident trend line, so anything
 * that implies a direction requires a minimum sample and otherwise reports
 * `flat` or `null`. Overstating certainty is worse than saying nothing.
 */

/** Arithmetic mean, or `null` for an empty list. */
export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

/** Population standard deviation, or `null` for an empty list. */
export function standardDeviation(values: readonly number[]): number | null {
  const average = mean(values);
  if (average === null) return null;

  let sum = 0;
  for (const value of values) sum += (value - average) ** 2;
  return Math.sqrt(sum / values.length);
}

/**
 * Trailing rolling mean, one output per input.
 *
 * Trailing rather than centred, and short windows are averaged over whatever is
 * available rather than dropped. A centred window would need future attempts to
 * plot the most recent point, which is the point the player most wants to see.
 */
export function rollingMean(values: readonly number[], window: number): number[] {
  const size = Math.max(1, Math.floor(window));
  const out: number[] = [];

  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i] ?? 0;
    if (i >= size) sum -= values[i - size] ?? 0;
    const count = Math.min(i + 1, size);
    out.push(sum / count);
  }

  return out;
}

export interface Extent {
  readonly min: number;
  readonly max: number;
}

/** Min and max of a list, or `null` when empty. */
export function extent(values: readonly number[]): Extent | null {
  if (values.length === 0) return null;

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }

  return { min, max };
}

/**
 * Pads a flat extent so a chart has something to draw against.
 *
 * A single data point, or a run of identical scores, produces `min === max` and
 * a zero-height plot area. Widening it by `padding` keeps the line visible in the
 * middle of the chart instead of collapsed onto an axis.
 */
export function paddedExtent(values: readonly number[], padding = 5, floor = 0, ceiling = 100): Extent {
  const found = extent(values);
  if (found === null) return { min: floor, max: ceiling };

  if (found.max - found.min >= padding * 2) return found;

  const centre = (found.min + found.max) / 2;
  return {
    min: Math.max(floor, centre - padding),
    max: Math.min(ceiling, centre + padding),
  };
}

/** Direction of travel. `flat` covers both "steady" and "not enough data to say". */
export type Trend = 'up' | 'flat' | 'down';

/** Minimum samples before a trend is claimed at all. */
export const MIN_TREND_SAMPLES = 4;

/**
 * Composite points below which a change is treated as noise.
 *
 * Attempt-to-attempt composite varies by a few points on identical playing, so a
 * smaller change than this is not evidence of anything.
 */
export const TREND_DEAD_ZONE = 1.5;

export interface TrendResult {
  readonly trend: Trend;
  /** Signed change from the earlier half to the later half, in composite points. */
  readonly change: number;
  /** True when there were enough samples to say anything at all. */
  readonly confident: boolean;
}

/**
 * Compares the first half of a series with the second.
 *
 * Halves rather than a least-squares fit: the series is short, the player reads
 * it as "am I better than I was", and a regression slope over eight noisy points
 * conveys false precision. The dead zone stops normal variance reading as
 * improvement or decline.
 */
export function trendOf(values: readonly number[]): TrendResult {
  if (values.length < MIN_TREND_SAMPLES) {
    return { trend: 'flat', change: 0, confident: false };
  }

  const split = Math.floor(values.length / 2);
  const earlier = mean(values.slice(0, split));
  const later = mean(values.slice(values.length - split));
  if (earlier === null || later === null) {
    return { trend: 'flat', change: 0, confident: false };
  }

  const change = later - earlier;
  const trend: Trend =
    Math.abs(change) < TREND_DEAD_ZONE ? 'flat' : change > 0 ? 'up' : 'down';

  return { trend, change, confident: true };
}

/**
 * Reduces a series to at most `maxPoints` by averaging equal-width buckets.
 *
 * A key with 600 logged attempts would otherwise emit 600 SVG coordinates for a
 * chart 300 pixels wide. Averaging rather than sampling keeps the shape of the
 * data instead of showing whichever attempts happened to land on a bucket edge.
 */
export function downsample(values: readonly number[], maxPoints: number): number[] {
  const limit = Math.max(1, Math.floor(maxPoints));
  if (values.length <= limit) return [...values];

  const out: number[] = [];
  for (let i = 0; i < limit; i += 1) {
    const start = Math.floor((i * values.length) / limit);
    const end = Math.max(start + 1, Math.floor(((i + 1) * values.length) / limit));
    const bucket = values.slice(start, end);
    out.push(mean(bucket) ?? 0);
  }

  return out;
}

/**
 * Maps a value into 0–1 within an extent.
 *
 * Clamped, and a zero-width extent maps to the middle rather than to `Infinity`:
 * a chart drawn from one data point should show the point, not vanish.
 */
export function normalise(value: number, range: Extent): number {
  const span = range.max - range.min;
  if (span <= 0) return 0.5;
  return Math.min(1, Math.max(0, (value - range.min) / span));
}
