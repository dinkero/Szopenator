/**
 * The single entry point the stats screen calls.
 *
 * One function assembles the whole screen's data from a profile plus an optional
 * archive index, so the component holds no aggregation logic at all — it maps
 * over the result and draws. That is what makes every number on the screen
 * testable without a DOM.
 *
 * `today` is a parameter, not a clock reading. It must be the player's *local*
 * day, which is what `game/profileStore.todayKey()` produces: a late-evening
 * session belongs to the evening it happened, not to the next UTC day.
 */

import type { Profile } from '../profile/profile';
import { levelProgress, type LevelProgress } from '../progression/xp';
import { summariseMastery, type MasterySummary } from '../progression/mastery';
import {
  currentRun,
  longestRun,
  normaliseDayKeys,
  type DayKey,
} from './days';
import {
  buildHeatmap,
  countAttemptsByDay,
  heatmapCoaching,
  summariseHeatmap,
  type Heatmap,
  type HeatmapSummary,
} from './heatmap';
import {
  buildKeyProgress,
  keyCoverageCoaching,
  summariseKeyCoverage,
  type CellHand,
  type KeyCoverage,
  type KeyProgress,
} from './keyProgress';
import {
  buildSessions,
  summariseHistory,
  unmatchedArchiveEntries,
  type ArchiveEntry,
  type HistorySummary,
  type PracticeSession,
} from './sessions';
import { downsample, rollingMean, trendOf, type TrendResult } from './series';

/** Sessions listed by default. Enough to scroll, not enough to be a wall. */
export const DEFAULT_SESSION_LIMIT = 30;

/** Points on the overall progress line. */
export const OVERALL_SERIES_MAX_POINTS = 60;

/** Smoothing window on the overall progress line. */
export const OVERALL_SMOOTHING_WINDOW = 5;

export interface StatsOverview {
  readonly today: DayKey;
  /** True when there is nothing at all to show, so the screen can invite instead. */
  readonly empty: boolean;

  readonly heatmap: Heatmap;
  readonly heatmapSummary: HeatmapSummary;
  readonly heatmapCoaching: string;

  readonly keys: readonly KeyProgress[];
  readonly keyCoverage: KeyCoverage;
  readonly keyCoaching: string;

  readonly sessions: readonly PracticeSession[];
  readonly history: HistorySummary;
  /** Recordings with no matching logged attempt; still openable in a DAW. */
  readonly orphanedRecordings: readonly ArchiveEntry[];

  /** Composite of every logged attempt, oldest first, downsampled for drawing. */
  readonly overallSeries: readonly number[];
  readonly overallSmoothed: readonly number[];
  readonly overallTrend: TrendResult;

  readonly level: LevelProgress;
  readonly mastery: MasterySummary;
  readonly totalAttempts: number;
  /** Every day the player practised, including days aged out of the log. */
  readonly practiceDayCount: number;
  readonly longestPracticeRun: number;
  readonly currentPracticeRun: number;
}

export interface StatsOverviewOptions {
  readonly archive?: readonly ArchiveEntry[];
  /** Length of the heatmap window in days. */
  readonly heatmapDays?: number;
  readonly sessionLimit?: number;
  /** Restrict per-key charts to one drill. */
  readonly drillId?: string;
  /** Restrict per-key charts to one hand. Omit to combine both. */
  readonly hand?: CellHand;
}

/**
 * Builds every figure the stats screen shows.
 *
 * Total attempts come from `profile.totalAttempts` rather than the log length,
 * because the log is capped: a long-term player's lifetime count must not appear
 * to shrink once their oldest attempts are trimmed.
 */
export function buildStatsOverview(
  profile: Profile,
  today: DayKey,
  options: StatsOverviewOptions = {}
): StatsOverview {
  const attempts = profile.attemptLog;
  const cells = Object.values(profile.cells);

  const heatmapOptions = {
    attemptsByDay: countAttemptsByDay(attempts),
    practiceDays: profile.practiceDays,
    ...(options.heatmapDays === undefined ? {} : { days: options.heatmapDays }),
  };
  const heatmap = buildHeatmap(today, heatmapOptions);
  const heatmapSummary = summariseHeatmap(heatmap);

  const keys = buildKeyProgress(attempts, cells, {
    ...(options.drillId === undefined ? {} : { drillId: options.drillId }),
    ...(options.hand === undefined ? {} : { hand: options.hand }),
  });
  const keyCoverage = summariseKeyCoverage(keys);

  const sessions = buildSessions(attempts, {
    ...(options.archive === undefined ? {} : { archive: options.archive }),
    today,
    limit: options.sessionLimit ?? DEFAULT_SESSION_LIMIT,
  });

  // Chronological, so the overall line reads left to right as time.
  const ordered = [...attempts].sort((a, b) => a.at.localeCompare(b.at));
  const composites = ordered.map((entry) => entry.composite);
  const overallSeries = downsample(composites, OVERALL_SERIES_MAX_POINTS);

  const practiceDays = normaliseDayKeys(profile.practiceDays);

  return {
    today,
    // "Nothing yet" means no attempts and no practice days. A migrated v1
    // profile has practice days but an empty log, and must not read as empty.
    empty: attempts.length === 0 && practiceDays.length === 0 && profile.totalAttempts === 0,

    heatmap,
    heatmapSummary,
    heatmapCoaching: heatmapCoaching(heatmapSummary),

    keys,
    keyCoverage,
    keyCoaching: keyCoverageCoaching(keyCoverage),

    sessions,
    history: summariseHistory(sessions),
    orphanedRecordings: unmatchedArchiveEntries(attempts, options.archive ?? []),

    overallSeries,
    overallSmoothed: rollingMean(overallSeries, OVERALL_SMOOTHING_WINDOW),
    overallTrend: trendOf(composites),

    level: levelProgress(profile.totalXp),
    mastery: summariseMastery(cells),
    totalAttempts: profile.totalAttempts,
    practiceDayCount: practiceDays.length,
    longestPracticeRun: longestRun(practiceDays),
    currentPracticeRun: currentRun(practiceDays, today),
  };
}

/**
 * One-line summary for the top of the screen.
 *
 * Never a scolding, and never a claim the data cannot support: it reports what
 * happened and points at the next thing. A player returning after a long gap gets
 * a welcome rather than an accusation.
 */
export function overviewHeadline(overview: StatsOverview): string {
  if (overview.empty) {
    return 'No history yet. Play one drill and this whole screen starts filling in.';
  }

  if (overview.currentPracticeRun >= 2) {
    return `${overview.currentPracticeRun} days running, ${overview.totalAttempts} attempts logged. The graphs are starting to mean something.`;
  }

  if (overview.overallTrend.confident && overview.overallTrend.trend === 'up') {
    return `${overview.totalAttempts} attempts logged, and your scores are climbing. Push a tempo rung.`;
  }

  if (overview.overallTrend.confident && overview.overallTrend.trend === 'down') {
    return `${overview.totalAttempts} attempts logged. Recent runs are a touch below your best — back off a rung and let the evenness settle.`;
  }

  return `${overview.totalAttempts} attempts logged across ${overview.practiceDayCount} days. Pick a key and add to it.`;
}
