/**
 * Calendar heatmap: bucketing and grid construction.
 *
 * The grid is built as whole weeks of exactly seven cells, with the leading and
 * trailing partial weeks padded out. That is the only shape that makes a
 * column-per-week layout line up, and it is why every cell carries an explicit
 * `inRange` flag instead of the renderer trying to infer padding from position.
 *
 * The bucketing decision worth explaining: intensity is **relative to the
 * player's own busiest day**, not an absolute attempt count. A player who does
 * one drill a day would otherwise see a uniformly dim calendar forever, which
 * reports "you have practised every day for a month" as failure. Levels are
 * therefore a rank within the player's own range, and level 1 always means "you
 * showed up".
 *
 * Pure module: `today` is passed in, never read from a clock.
 */

import {
  addDays,
  dayIndex,
  dayRange,
  dayFromIndex,
  differenceInDays,
  isDayKey,
  monthKeyOf,
  normaliseDayKeys,
  parseDayKey,
  shortMonthName,
  startOfWeek,
  weekdayOf,
  type DayKey,
  type Weekday,
  DEFAULT_WEEK_START,
} from './days';

/** Intensity level of a heatmap cell. 0 means no practice at all. */
export type HeatLevel = 0 | 1 | 2 | 3 | 4;

/** Highest non-zero level. Four shades is what a small square can distinguish. */
export const MAX_HEAT_LEVEL: HeatLevel = 4;

export interface HeatmapCell {
  readonly day: DayKey;
  /** Attempts completed on this day. */
  readonly attempts: number;
  readonly level: HeatLevel;
  /**
   * False for the padding cells at the start and end of the grid, so the
   * renderer can draw them as empty space rather than as zero-practice days.
   */
  readonly inRange: boolean;
  /** True for the day the player is looking at the screen on. */
  readonly isToday: boolean;
  /** True when this day is after today, i.e. not yet lived. */
  readonly isFuture: boolean;
}

/** A column of the grid: one week, always seven cells, top to bottom. */
export interface HeatmapWeek {
  readonly startDay: DayKey;
  readonly days: readonly HeatmapCell[];
}

export interface HeatmapMonthLabel {
  /** Index of the week column this label sits above. */
  readonly weekIndex: number;
  /** e.g. `Aug`. */
  readonly label: string;
  /** `YYYY-MM`, for a stable React key. */
  readonly monthKey: string;
}

export interface Heatmap {
  readonly weeks: readonly HeatmapWeek[];
  readonly monthLabels: readonly HeatmapMonthLabel[];
  readonly weekStartsOn: Weekday;
  readonly from: DayKey;
  readonly to: DayKey;
  /** Attempts on the busiest day in range; 0 when nothing was practised. */
  readonly busiestDayAttempts: number;
  /** Days in range on which the player practised. */
  readonly practisedDayCount: number;
  /** Total attempts counted in range. */
  readonly totalAttempts: number;
}

/** Days shown by default: about three months, which fits a panel without scrolling. */
export const DEFAULT_HEATMAP_DAYS = 98;

/**
 * Counts attempts per day.
 *
 * Accepts anything with a `day`, so it works over the attempt log without the
 * caller reshaping it first. Entries whose day is not a real calendar day are
 * dropped — that is the same rubbish `normaliseDayKeys` filters, and it must not
 * become a phantom column.
 */
export function countAttemptsByDay(
  entries: readonly { readonly day: string }[]
): Map<DayKey, number> {
  const counts = new Map<DayKey, number>();
  for (const entry of entries) {
    if (!isDayKey(entry.day)) continue;
    counts.set(entry.day, (counts.get(entry.day) ?? 0) + 1);
  }
  return counts;
}

/**
 * Intensity level for a day.
 *
 * Any practice at all scores at least 1: showing up is the behaviour the
 * calendar is trying to reinforce, so it must never render as nothing. Above
 * that, levels are quartiles of the player's own busiest day.
 */
export function heatLevel(attempts: number, busiest: number): HeatLevel {
  if (attempts <= 0) return 0;
  if (busiest <= 1) return 1;

  const share = Math.min(1, attempts / busiest);
  const level = Math.ceil(share * MAX_HEAT_LEVEL);
  return Math.min(MAX_HEAT_LEVEL, Math.max(1, level)) as HeatLevel;
}

export interface HeatmapOptions {
  /** Attempts per day. Days absent from the map count as zero. */
  readonly attemptsByDay?: ReadonlyMap<DayKey, number>;
  /**
   * Practice days from the profile. Any day listed here but missing from
   * `attemptsByDay` still counts as practised with one attempt, so history that
   * predates the attempt log — or that has aged out of it — is not erased.
   */
  readonly practiceDays?: readonly string[];
  readonly weekStartsOn?: Weekday;
  /** Length of the window ending at `today`. Ignored when `from` is given. */
  readonly days?: number;
  /** Explicit start of the range, for a fixed window such as a single month. */
  readonly from?: DayKey;
  /** Explicit end of the range. Defaults to `today`. */
  readonly to?: DayKey;
}

/**
 * Builds the heatmap grid.
 *
 * Degrades rather than throws: an invalid `today` or an inverted range yields an
 * empty grid, because a stats screen that cannot render is worse than one that
 * renders nothing.
 */
export function buildHeatmap(today: DayKey, options: HeatmapOptions = {}): Heatmap {
  const weekStartsOn = options.weekStartsOn ?? DEFAULT_WEEK_START;
  const todayIndex = dayIndex(today);

  const attemptsByDay = options.attemptsByDay ?? new Map<DayKey, number>();
  const practiceDays = new Set(normaliseDayKeys(options.practiceDays ?? []));

  if (todayIndex === null) {
    return emptyHeatmap(today, weekStartsOn);
  }

  const to = options.to !== undefined && isDayKey(options.to) ? options.to : today;
  const windowDays = Math.max(1, Math.floor(options.days ?? DEFAULT_HEATMAP_DAYS));
  const from =
    options.from !== undefined && isDayKey(options.from)
      ? options.from
      : addDays(to, -(windowDays - 1));

  const span = differenceInDays(from, to);
  if (span === null || span < 0) return emptyHeatmap(today, weekStartsOn);

  const attemptsFor = (day: DayKey): number => {
    const logged = attemptsByDay.get(day) ?? 0;
    // A practice day with no surviving log entries still happened.
    if (logged > 0) return logged;
    return practiceDays.has(day) ? 1 : 0;
  };

  const inRangeDays = dayRange(from, to);

  let busiest = 0;
  let practisedDayCount = 0;
  let totalAttempts = 0;
  for (const day of inRangeDays) {
    const attempts = attemptsFor(day);
    if (attempts > busiest) busiest = attempts;
    if (attempts > 0) practisedDayCount += 1;
    totalAttempts += attempts;
  }

  // Pad out to whole weeks so every column has seven rows.
  const gridStart = startOfWeek(from, weekStartsOn);
  const gridEnd = addDays(startOfWeek(to, weekStartsOn), 6);
  const gridStartIndex = dayIndex(gridStart);
  const gridEndIndex = dayIndex(gridEnd);
  if (gridStartIndex === null || gridEndIndex === null) {
    return emptyHeatmap(today, weekStartsOn);
  }

  const fromIndex = dayIndex(from);
  const toIndex = dayIndex(to);
  if (fromIndex === null || toIndex === null) return emptyHeatmap(today, weekStartsOn);

  const weeks: HeatmapWeek[] = [];
  const monthLabels: HeatmapMonthLabel[] = [];
  let lastLabelledMonth: string | null = null;

  for (let weekStart = gridStartIndex; weekStart <= gridEndIndex; weekStart += 7) {
    const cells: HeatmapCell[] = [];

    for (let offset = 0; offset < 7; offset += 1) {
      const index = weekStart + offset;
      const day = dayFromIndex(index);
      const inRange = index >= fromIndex && index <= toIndex;
      const attempts = inRange ? attemptsFor(day) : 0;

      cells.push({
        day,
        attempts,
        level: inRange ? heatLevel(attempts, busiest) : 0,
        inRange,
        isToday: index === todayIndex,
        isFuture: index > todayIndex,
      });
    }

    const weekIndex = weeks.length;
    const startDay = dayFromIndex(weekStart);
    weeks.push({ startDay, days: cells });

    // Label a column when the month of its first in-range day changes. Using the
    // first in-range day rather than the padded start keeps the label from
    // appearing a column early on the leading partial week.
    const firstInRange = cells.find((cell) => cell.inRange);
    const monthKey = monthKeyOf(firstInRange?.day ?? startDay);
    if (monthKey !== null && monthKey !== lastLabelledMonth) {
      const parsed = parseDayKey(firstInRange?.day ?? startDay);
      if (parsed !== null) {
        monthLabels.push({ weekIndex, label: shortMonthName(parsed.month), monthKey });
      }
      lastLabelledMonth = monthKey;
    }
  }

  return {
    weeks,
    monthLabels,
    weekStartsOn,
    from,
    to,
    busiestDayAttempts: busiest,
    practisedDayCount,
    totalAttempts,
  };
}

function emptyHeatmap(from: DayKey, weekStartsOn: Weekday): Heatmap {
  return {
    weeks: [],
    monthLabels: [],
    weekStartsOn,
    from,
    to: from,
    busiestDayAttempts: 0,
    practisedDayCount: 0,
    totalAttempts: 0,
  };
}

/** Row index a day occupies in a week column, given the week start. */
export function heatmapRowOf(day: DayKey, weekStartsOn: Weekday = DEFAULT_WEEK_START): number {
  const weekday = weekdayOf(day);
  if (weekday === null) return 0;
  return (weekday - weekStartsOn + 7) % 7;
}

export interface HeatmapSummary {
  readonly practisedDayCount: number;
  readonly totalAttempts: number;
  readonly busiestDayAttempts: number;
  /** Mean attempts across the days actually practised, not across the window. */
  readonly meanAttemptsPerActiveDay: number;
  readonly windowDays: number;
  /** 0–1 share of the window with any practice on it. */
  readonly consistency: number;
}

/**
 * Headline numbers for the heatmap panel.
 *
 * The mean is over *active* days deliberately. Averaging over the whole window
 * would report a thin week as "0.3 attempts a day", which is a number designed
 * to make someone feel bad rather than to tell them anything.
 */
export function summariseHeatmap(heatmap: Heatmap): HeatmapSummary {
  const windowDays = (differenceInDays(heatmap.from, heatmap.to) ?? -1) + 1;

  return {
    practisedDayCount: heatmap.practisedDayCount,
    totalAttempts: heatmap.totalAttempts,
    busiestDayAttempts: heatmap.busiestDayAttempts,
    meanAttemptsPerActiveDay:
      heatmap.practisedDayCount === 0 ? 0 : heatmap.totalAttempts / heatmap.practisedDayCount,
    windowDays: Math.max(0, windowDays),
    consistency: windowDays <= 0 ? 0 : heatmap.practisedDayCount / windowDays,
  };
}

/**
 * Coaching line for the heatmap.
 *
 * A thin week has to read as an invitation. There is no branch here that scolds:
 * the worst case is "the calendar is empty, here is how to put something on it",
 * which is information plus a next action rather than a judgement.
 */
export function heatmapCoaching(summary: HeatmapSummary): string {
  if (summary.practisedDayCount === 0) {
    return 'Nothing on the calendar yet. One drill today puts the first square on it.';
  }
  if (summary.practisedDayCount === 1) {
    return 'One day down. Come back tomorrow and the pattern starts to show.';
  }
  if (summary.consistency >= 0.8) {
    return `${summary.practisedDayCount} of the last ${summary.windowDays} days. That is a habit, not a streak.`;
  }
  if (summary.consistency >= 0.4) {
    return `${summary.practisedDayCount} days in the last ${summary.windowDays}. Adding one more day a week is the easiest win here.`;
  }
  return `${summary.practisedDayCount} days so far. Short and frequent beats long and rare — even ten minutes counts.`;
}
