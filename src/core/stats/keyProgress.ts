/**
 * Per-key progress across the 12 keys.
 *
 * Two things here are worth stating plainly, because getting either wrong would
 * break a hard rule rather than merely a chart:
 *
 *  1. **Key names come from a `KeyContext`, never from a bare pitch class.** Each
 *     row is labelled with the contextual spelling, so the chart reads `Bb` and
 *     `F#` rather than `A#` and `Gb`. The Polish `H` cannot appear because the
 *     name is produced by `core/theory`.
 *  2. **Nothing here reports fingering.** MIDI cannot see which finger played a
 *     key, so there is no per-finger series and no claim that one exists.
 *
 * Cell ids are parsed locally rather than imported from `data/drills`, because
 * `core/` may not reach outward into sibling layers. The format
 * `drillId:tonic:hand` is the contract between the two.
 */

import { SEMITONES_PER_OCTAVE, type PitchClass } from '../theory/pitch';
import { circleOfFifths, keyContext, keyName } from '../theory/scale';
import type { MasteryCell, MasteryTier } from '../progression/mastery';
import type { Grade } from '../scoring/scoring';
import { isDayKey, type DayKey } from './days';
import {
  downsample,
  mean,
  rollingMean,
  trendOf,
  type Trend,
  type TrendResult,
} from './series';

/** Hand a cell belongs to. Mirrors `core/fingering`'s `Hand` without importing UI concerns. */
export type CellHand = 'right' | 'left';

export interface CellCoordinates {
  readonly drillId: string;
  readonly tonic: PitchClass;
  readonly hand: CellHand;
}

/**
 * Splits a `drillId:tonic:hand` cell id.
 *
 * Returns `null` rather than guessing for anything that does not parse: a
 * fabricated coordinate would silently file an attempt under the wrong key,
 * which is worse than omitting it from the chart.
 */
export function parseCellCoordinates(id: string): CellCoordinates | null {
  const parts = id.split(':');
  if (parts.length !== 3) return null;

  const [drillId, tonicText, handText] = parts;
  if (drillId === undefined || drillId === '' || tonicText === undefined) return null;

  const tonic = Number.parseInt(tonicText, 10);
  if (!Number.isInteger(tonic) || tonic < 0 || tonic >= SEMITONES_PER_OCTAVE) return null;

  if (handText !== 'right' && handText !== 'left') return null;

  return { drillId, tonic, hand: handText };
}

/** Minimal shape this module needs from a logged attempt. */
export interface KeyAttempt {
  readonly day: string;
  readonly at: string;
  readonly cellId: string;
  readonly composite: number;
  readonly bpm: number;
  readonly evenness: number;
  readonly accuracy: number;
  readonly grade: Grade;
}

export interface KeyProgress {
  readonly tonic: PitchClass;
  /** Contextual spelling, e.g. `Bb`. Never a bare sharp/flat guess. */
  readonly keyName: string;
  readonly attempts: number;
  /** Composite of each attempt, oldest first. */
  readonly series: readonly number[];
  /** Smoothed series for the chart line. */
  readonly smoothed: readonly number[];
  /** Mean composite across logged attempts, or `null` when there are none. */
  readonly meanComposite: number | null;
  readonly bestComposite: number | null;
  /** Highest bpm attempted in this key, or `null`. */
  readonly bestBpm: number | null;
  readonly meanEvenness: number | null;
  readonly meanAccuracy: number | null;
  /** Best tier reached across this key's cells, both hands. */
  readonly tier: MasteryTier;
  readonly lastPractisedDay: DayKey | null;
  readonly trend: Trend;
  readonly trendChange: number;
  readonly trendConfident: boolean;
}

/** Points plotted per key line. Beyond this the series is bucket-averaged. */
export const KEY_SERIES_MAX_POINTS = 40;

/** Window of the smoothing line over a key's attempts. */
export const KEY_SMOOTHING_WINDOW = 4;

const TIER_RANK: Readonly<Record<MasteryTier, number>> = {
  none: 0,
  bronze: 1,
  silver: 2,
  gold: 3,
};

export interface KeyProgressOptions {
  /** Restrict to one drill, e.g. `scaleRunner`. Omit to include every drill. */
  readonly drillId?: string;
  /** Restrict to one hand. Omit to combine both. */
  readonly hand?: CellHand;
  readonly maxPoints?: number;
  readonly smoothingWindow?: number;
}

/**
 * Builds one row per key, in circle-of-fifths order.
 *
 * Every one of the 12 keys is always returned, including keys the player has
 * never touched. The empty rows are the point: the plan's key-variety goal is
 * only visible if the chart shows the gaps as well as the progress.
 */
export function buildKeyProgress(
  attempts: readonly KeyAttempt[],
  cells: readonly MasteryCell[] = [],
  options: KeyProgressOptions = {}
): KeyProgress[] {
  const maxPoints = options.maxPoints ?? KEY_SERIES_MAX_POINTS;
  const window = options.smoothingWindow ?? KEY_SMOOTHING_WINDOW;

  const matches = (coordinates: CellCoordinates | null): coordinates is CellCoordinates => {
    if (coordinates === null) return false;
    if (options.drillId !== undefined && coordinates.drillId !== options.drillId) return false;
    if (options.hand !== undefined && coordinates.hand !== options.hand) return false;
    return true;
  };

  const byKey = new Map<PitchClass, KeyAttempt[]>();
  for (const attempt of attempts) {
    const coordinates = parseCellCoordinates(attempt.cellId);
    if (!matches(coordinates)) continue;
    const bucket = byKey.get(coordinates.tonic);
    if (bucket === undefined) byKey.set(coordinates.tonic, [attempt]);
    else bucket.push(attempt);
  }

  const tierByKey = new Map<PitchClass, MasteryTier>();
  const cellDayByKey = new Map<PitchClass, DayKey>();
  const cellBpmByKey = new Map<PitchClass, number>();

  for (const cell of cells) {
    const coordinates = parseCellCoordinates(cell.id);
    if (!matches(coordinates)) continue;

    const existing = tierByKey.get(coordinates.tonic) ?? 'none';
    if (TIER_RANK[cell.tier] > TIER_RANK[existing]) tierByKey.set(coordinates.tonic, cell.tier);

    if (cell.lastPracticedDay !== null && isDayKey(cell.lastPracticedDay)) {
      const known = cellDayByKey.get(coordinates.tonic);
      if (known === undefined || cell.lastPracticedDay > known) {
        cellDayByKey.set(coordinates.tonic, cell.lastPracticedDay);
      }
    }

    if (cell.bestBpm > (cellBpmByKey.get(coordinates.tonic) ?? 0)) {
      cellBpmByKey.set(coordinates.tonic, cell.bestBpm);
    }
  }

  return circleOfFifths().map((tonic) => {
    // Sorted by timestamp so an imported or out-of-order log still plots left to
    // right in the order the attempts happened.
    const keyAttempts = [...(byKey.get(tonic) ?? [])].sort((a, b) => a.at.localeCompare(b.at));

    const composites = keyAttempts.map((a) => a.composite);
    const series = downsample(composites, maxPoints);
    const evenness = keyAttempts.map((a) => a.evenness);
    const accuracy = keyAttempts.map((a) => a.accuracy);

    const logDays = keyAttempts.map((a) => a.day).filter(isDayKey);
    const latestLogDay = logDays.length === 0 ? null : logDays.reduce((a, b) => (a > b ? a : b));
    const cellDay = cellDayByKey.get(tonic) ?? null;
    const lastPractisedDay =
      latestLogDay === null
        ? cellDay
        : cellDay === null
          ? latestLogDay
          : latestLogDay > cellDay
            ? latestLogDay
            : cellDay;

    const bpms = keyAttempts.map((a) => a.bpm);
    const cellBpm = cellBpmByKey.get(tonic) ?? 0;
    const bestBpm = Math.max(cellBpm, ...(bpms.length > 0 ? bpms : [0]));

    const trend: TrendResult = trendOf(composites);

    return {
      tonic,
      keyName: keyName(keyContext(tonic, 'major')),
      attempts: keyAttempts.length,
      series,
      smoothed: rollingMean(series, window),
      meanComposite: mean(composites),
      bestComposite: composites.length === 0 ? null : Math.max(...composites),
      bestBpm: bestBpm > 0 ? bestBpm : null,
      meanEvenness: mean(evenness),
      meanAccuracy: mean(accuracy),
      tier: tierByKey.get(tonic) ?? 'none',
      lastPractisedDay,
      trend: trend.trend,
      trendChange: trend.change,
      trendConfident: trend.confident,
    };
  });
}

export interface KeyCoverage {
  /** Keys with at least one logged attempt or a practised cell. */
  readonly touched: number;
  readonly total: number;
  /** Names of keys never played, in circle-of-fifths order. */
  readonly untouched: readonly string[];
  /** Weakest touched key by mean composite, or `null` when nothing is touched. */
  readonly weakest: KeyProgress | null;
  /** Strongest touched key by mean composite. */
  readonly strongest: KeyProgress | null;
  /** Longest-neglected touched key, by last practised day. */
  readonly stalest: KeyProgress | null;
}

/**
 * Coverage across the 12 keys.
 *
 * "Touched" counts a key with a practised cell even when its attempts have aged
 * out of the log, so a long-term player is never told they have not played a key
 * they have in fact mastered.
 */
export function summariseKeyCoverage(rows: readonly KeyProgress[]): KeyCoverage {
  const touchedRows = rows.filter(
    (row) => row.attempts > 0 || row.tier !== 'none' || row.lastPractisedDay !== null
  );

  const withMean = touchedRows.filter((row) => row.meanComposite !== null);

  const weakest = withMean.reduce<KeyProgress | null>(
    (best, row) =>
      best === null || (row.meanComposite ?? 0) < (best.meanComposite ?? 0) ? row : best,
    null
  );
  const strongest = withMean.reduce<KeyProgress | null>(
    (best, row) =>
      best === null || (row.meanComposite ?? 0) > (best.meanComposite ?? 0) ? row : best,
    null
  );

  const dated = touchedRows.filter((row) => row.lastPractisedDay !== null);
  const stalest = dated.reduce<KeyProgress | null>(
    (oldest, row) =>
      oldest === null || (row.lastPractisedDay ?? '') < (oldest.lastPractisedDay ?? '')
        ? row
        : oldest,
    null
  );

  return {
    touched: touchedRows.length,
    total: rows.length,
    untouched: rows.filter((row) => !touchedRows.includes(row)).map((row) => row.keyName),
    weakest,
    strongest,
    stalest,
  };
}

/**
 * Coaching line for the per-key panel.
 *
 * Framed as the next challenge, never as a deficiency. An untouched key is "new
 * ground", not a gap in the player's ability, which is both kinder and more
 * accurate — they have not failed at it, they have not met it.
 */
export function keyCoverageCoaching(coverage: KeyCoverage): string {
  if (coverage.touched === 0) {
    return 'Twelve keys waiting. C major is the usual first stop.';
  }

  const firstUntouched = coverage.untouched[0];
  if (firstUntouched !== undefined) {
    return `${coverage.touched} of ${coverage.total} keys under your hands. ${firstUntouched} major is new ground whenever you want it.`;
  }

  if (coverage.weakest !== null && coverage.weakest.attempts > 0) {
    return `All ${coverage.total} keys played. ${coverage.weakest.keyName} major is the one with the most room left.`;
  }

  return `All ${coverage.total} keys played. Pick the one that felt least comfortable and push its tempo.`;
}
