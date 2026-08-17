/**
 * Calendar arithmetic on `YYYY-MM-DD` day keys.
 *
 * The stats screens live and die on this module. A calendar heatmap is the one
 * place where an off-by-one looks completely plausible until the 1st of a month
 * lands on the first column, so every operation here is on plain day keys and
 * whole-day integers — never on `Date` objects carrying a local timezone.
 *
 * Two rules keep it honest:
 *
 *  1. **A day key is only valid if it names a real day.** `core/profile` accepts
 *     anything matching the `YYYY-MM-DD` shape, so a hand-edited file can hold
 *     `2026-02-30`. `parseDayKey` rejects it; `normaliseDayKeys` drops it.
 *  2. **Arithmetic runs through a day index**, the count of whole days since
 *     1970-01-01. Adding a month, crossing a year boundary and crossing a leap
 *     day are then all the same operation, which is why none of them can have
 *     its own bug.
 *
 * Pure module: no clock. "Today" is always passed in.
 */

import { toDayKey, type DayKey } from '../progression/streak';

export type { DayKey };

/** Structural shape of a day key. Says nothing about whether the day exists. */
export const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const MS_PER_DAY = 86_400_000;

/** Day of the week, 0 = Sunday through 6 = Saturday, as `Date.getUTCDay` reports. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Which column a calendar grid starts on. Monday by default, per the player's locale. */
export const DEFAULT_WEEK_START: Weekday = 1;

export interface CalendarDate {
  readonly year: number;
  /** 1–12. Not the zero-based month `Date` uses; that is a classic source of drift. */
  readonly month: number;
  readonly day: number;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Number of days in a month. `month` is 1–12. */
export function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

/**
 * Parses a day key, returning `null` unless it names a day that actually exists.
 *
 * `2026-02-30` and `2025-02-29` are rejected. This is the gate that stops a
 * corrupt stored day from silently shifting a whole calendar grid by one column.
 */
export function parseDayKey(value: unknown): CalendarDate | null {
  if (typeof value !== 'string') return null;

  const match = DAY_KEY_PATTERN.exec(value);
  if (match === null) return null;

  const [, yearText, monthText, dayText] = match;
  if (yearText === undefined || monthText === undefined || dayText === undefined) return null;

  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);

  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;

  return { year, month, day };
}

/** True when `value` is a day key naming a real calendar day. */
export function isDayKey(value: unknown): value is DayKey {
  return parseDayKey(value) !== null;
}

/** Formats a calendar date as a day key. Throws for a date that does not exist. */
export function formatDayKey(date: CalendarDate): DayKey {
  if (date.day < 1 || date.day > daysInMonth(date.year, date.month)) {
    throw new Error(`No such day: ${date.year}-${date.month}-${date.day}`);
  }
  const year = date.year.toString().padStart(4, '0');
  const month = date.month.toString().padStart(2, '0');
  const day = date.day.toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Whole days from 1970-01-01 to `day`, or `null` for an invalid key.
 *
 * Every other arithmetic function is expressed in terms of this, so leap years
 * and year boundaries are handled in exactly one place.
 */
export function dayIndex(day: unknown): number | null {
  const parsed = parseDayKey(day);
  if (parsed === null) return null;
  return Math.round(Date.UTC(parsed.year, parsed.month - 1, parsed.day) / MS_PER_DAY);
}

/** The inverse of `dayIndex`. */
export function dayFromIndex(index: number): DayKey {
  return toDayKey(Math.round(index) * MS_PER_DAY);
}

/**
 * Adds (or subtracts) whole days.
 *
 * Throws for an invalid key rather than guessing: every caller in this module
 * validates its inputs first, so reaching here with a broken key means a bug
 * upstream that should be visible rather than papered over.
 */
export function addDays(day: DayKey, delta: number): DayKey {
  const index = dayIndex(day);
  if (index === null) throw new Error(`Invalid day key: "${day}". Expected a real YYYY-MM-DD day.`);
  return dayFromIndex(index + delta);
}

/** Whole days from `from` to `to`, negative when `to` precedes `from`. `null` if either is invalid. */
export function differenceInDays(from: unknown, to: unknown): number | null {
  const a = dayIndex(from);
  const b = dayIndex(to);
  if (a === null || b === null) return null;
  return b - a;
}

/** Day of the week for a day key, 0 = Sunday. `null` for an invalid key. */
export function weekdayOf(day: unknown): Weekday | null {
  const index = dayIndex(day);
  if (index === null) return null;
  // 1970-01-01 was a Thursday, which is index 0 and weekday 4.
  return ((((index + 4) % 7) + 7) % 7) as Weekday;
}

/** Start of the week containing `day`, given which weekday a week starts on. */
export function startOfWeek(day: DayKey, weekStartsOn: Weekday = DEFAULT_WEEK_START): DayKey {
  const weekday = weekdayOf(day);
  if (weekday === null) throw new Error(`Invalid day key: "${day}"`);
  const back = (weekday - weekStartsOn + 7) % 7;
  return addDays(day, -back);
}

/** End of the week containing `day`. */
export function endOfWeek(day: DayKey, weekStartsOn: Weekday = DEFAULT_WEEK_START): DayKey {
  return addDays(startOfWeek(day, weekStartsOn), 6);
}

/** First day of the month containing `day`. */
export function startOfMonth(day: DayKey): DayKey {
  const parsed = parseDayKey(day);
  if (parsed === null) throw new Error(`Invalid day key: "${day}"`);
  return formatDayKey({ ...parsed, day: 1 });
}

/** Last day of the month containing `day`. */
export function endOfMonth(day: DayKey): DayKey {
  const parsed = parseDayKey(day);
  if (parsed === null) throw new Error(`Invalid day key: "${day}"`);
  return formatDayKey({ ...parsed, day: daysInMonth(parsed.year, parsed.month) });
}

/** True when `day` is the first of its month. Drives calendar month labels. */
export function isFirstOfMonth(day: DayKey): boolean {
  return parseDayKey(day)?.day === 1;
}

/** `YYYY-MM` for a day key, for grouping by month. `null` if invalid. */
export function monthKeyOf(day: unknown): string | null {
  const parsed = parseDayKey(day);
  if (parsed === null) return null;
  return `${parsed.year.toString().padStart(4, '0')}-${parsed.month.toString().padStart(2, '0')}`;
}

const MONTH_NAMES: readonly string[] = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Short month name, e.g. `Feb`. Empty string for an out-of-range month. */
export function shortMonthName(month: number): string {
  return MONTH_NAMES[month - 1]?.slice(0, 3) ?? '';
}

/** Long month name, e.g. `February`. */
export function monthName(month: number): string {
  return MONTH_NAMES[month - 1] ?? '';
}

/**
 * Short label for a day, e.g. `15 Jan`. Includes the year only when it differs
 * from `relativeTo`, so a heatmap tooltip is not padded with a redundant 2026.
 */
export function dayLabel(day: DayKey, relativeTo?: DayKey): string {
  const parsed = parseDayKey(day);
  // An unparseable key is passed through verbatim rather than replaced: showing
  // the raw stored value is more useful than inventing a date.
  if (parsed === null) return day;

  const reference = relativeTo === undefined ? null : parseDayKey(relativeTo);
  const sameYear = reference !== null && reference.year === parsed.year;

  return sameYear
    ? `${parsed.day} ${shortMonthName(parsed.month)}`
    : `${parsed.day} ${shortMonthName(parsed.month)} ${parsed.year}`;
}

/** Weekday initials in display order, starting from `weekStartsOn`. */
export function weekdayInitials(weekStartsOn: Weekday = DEFAULT_WEEK_START): string[] {
  const initials = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const ordered: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const initial = initials[(weekStartsOn + i) % 7];
    ordered.push(initial ?? '');
  }
  return ordered;
}

/** Hard ceiling on a generated day range, so a corrupt bound cannot hang a render. */
export const MAX_RANGE_DAYS = 4000;

/**
 * Inclusive list of day keys from `from` to `to`.
 *
 * Returns an empty list when the range is inverted or either bound is invalid,
 * and is capped at `MAX_RANGE_DAYS`: a stats screen showing a truncated range is
 * recoverable, one that allocates ten million strings is not.
 */
export function dayRange(from: DayKey, to: DayKey, maxDays = MAX_RANGE_DAYS): DayKey[] {
  const start = dayIndex(from);
  const end = dayIndex(to);
  if (start === null || end === null || end < start) return [];

  const count = Math.min(end - start + 1, Math.max(0, maxDays));
  const days: DayKey[] = [];
  for (let i = 0; i < count; i += 1) days.push(dayFromIndex(start + i));
  return days;
}

/**
 * Sorted, de-duplicated list of the day keys that name real days.
 *
 * Everything that reaches the stats screens goes through here first. Duplicates
 * come from an imported profile, malformed keys from a hand-edited one, and
 * neither should be able to distort a chart.
 */
export function normaliseDayKeys(values: readonly unknown[]): DayKey[] {
  const seen = new Set<DayKey>();
  for (const value of values) {
    if (isDayKey(value)) seen.add(value);
  }
  return [...seen].sort();
}

/**
 * Longest run of consecutive days in a set of practice days.
 *
 * This is a *practice* run, not the Daily Challenge streak: it counts any day
 * the player played at all, which is why it can legitimately exceed the streak.
 */
export function longestRun(days: readonly DayKey[]): number {
  const sorted = normaliseDayKeys(days);
  let best = 0;
  let run = 0;
  let previous: number | null = null;

  for (const day of sorted) {
    const index = dayIndex(day);
    if (index === null) continue;
    run = previous !== null && index - previous === 1 ? run + 1 : 1;
    previous = index;
    if (run > best) best = run;
  }

  return best;
}

/**
 * Run of consecutive practice days ending today or yesterday.
 *
 * Yesterday counts so the number does not read as broken before the player has
 * had a chance to practise today — the same forgiveness the streak uses.
 */
export function currentRun(days: readonly DayKey[], today: DayKey): number {
  const set = new Set(normaliseDayKeys(days));
  const todayIndex = dayIndex(today);
  if (todayIndex === null) return 0;

  const startIndex = set.has(today)
    ? todayIndex
    : set.has(dayFromIndex(todayIndex - 1))
      ? todayIndex - 1
      : null;
  if (startIndex === null) return 0;

  let run = 0;
  for (let index = startIndex; set.has(dayFromIndex(index)); index -= 1) run += 1;
  return run;
}

/** Count of practice days within the last `windowDays` days, today inclusive. */
export function daysPractisedWithin(
  days: readonly DayKey[],
  today: DayKey,
  windowDays: number
): number {
  const todayIndex = dayIndex(today);
  if (todayIndex === null || windowDays <= 0) return 0;

  const first = todayIndex - (windowDays - 1);
  let count = 0;
  for (const day of normaliseDayKeys(days)) {
    const index = dayIndex(day);
    if (index === null) continue;
    if (index >= first && index <= todayIndex) count += 1;
  }
  return count;
}
