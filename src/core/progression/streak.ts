/**
 * Streak tracking with forgiving decay.
 *
 * A hard reset is the standard design and it is the wrong one here: losing a
 * 40-day streak to one bad day makes people quit rather than try again. So a
 * missed day *subtracts* from the streak instead of zeroing it, and the
 * subtraction escalates with consecutive misses. Loss is felt, but recovery is
 * always plausible.
 *
 * Dates are handled as plain `YYYY-MM-DD` day keys, not `Date` objects, so the
 * whole module stays pure and timezone-stable. Whoever calls it decides what
 * "today" means in the player's local time.
 */

/** A calendar day as `YYYY-MM-DD`. */
export type DayKey = string;

export interface StreakState {
  readonly current: number;
  readonly longest: number;
  /** Day the Daily Challenge was last completed, or `null` if never. */
  readonly lastCompletedDay: DayKey | null;
}

export const INITIAL_STREAK: StreakState = {
  current: 0,
  longest: 0,
  lastCompletedDay: null,
};

/** Days subtracted for the nth consecutive missed day: 2, then 3, then 4... */
export function decayForMissedDays(missedDays: number): number {
  if (missedDays <= 0) return 0;
  // 1 missed day costs 2; each further missed day costs one more than the last.
  // 1 -> 2, 2 -> 5, 3 -> 9, matching "two consecutive missed days subtract 3".
  let total = 0;
  for (let i = 1; i <= missedDays; i += 1) total += i + 1;
  return total;
}

/** Parses a `YYYY-MM-DD` key into a UTC-midnight timestamp. */
function dayToUtcMs(day: DayKey): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new Error(`Invalid day key: "${day}". Expected YYYY-MM-DD.`);
  const [, year, month, date] = match;
  if (year === undefined || month === undefined || date === undefined) {
    throw new Error(`Invalid day key: "${day}"`);
  }
  return Date.UTC(Number(year), Number(month) - 1, Number(date));
}

const MS_PER_DAY = 86_400_000;

/** Whole days from `from` to `to`. Negative if `to` precedes `from`. */
export function daysBetween(from: DayKey, to: DayKey): number {
  return Math.round((dayToUtcMs(to) - dayToUtcMs(from)) / MS_PER_DAY);
}

/** Formats a UTC timestamp as a day key. Provided so callers need not duplicate it. */
export function toDayKey(timestampMs: number): DayKey {
  const date = new Date(timestampMs);
  const year = date.getUTCFullYear().toString().padStart(4, '0');
  const month = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  const day = date.getUTCDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export interface StreakUpdate {
  readonly state: StreakState;
  /** Streak value before this update, for the "21 → 19" display. */
  readonly previous: number;
  /** Days lost to decay, if any. */
  readonly decayed: number;
  /** True when this update advanced the streak. */
  readonly advanced: boolean;
}

/**
 * Applies decay for time passed without completing the Daily Challenge.
 *
 * Call this on app open, before showing the home screen, so the player sees an
 * honest streak number rather than a stale one. Idempotent within a day: calling
 * it repeatedly on the same day does not compound the loss, because decay is
 * computed from the gap to `today` rather than accumulated.
 */
export function applyDecay(state: StreakState, today: DayKey): StreakUpdate {
  if (state.lastCompletedDay === null) {
    return { state, previous: state.current, decayed: 0, advanced: false };
  }

  const gap = daysBetween(state.lastCompletedDay, today);

  // Same day or the very next day: nothing missed yet.
  if (gap <= 1) {
    return { state, previous: state.current, decayed: 0, advanced: false };
  }

  const missedDays = gap - 1;
  const penalty = decayForMissedDays(missedDays);
  const current = Math.max(0, state.current - penalty);

  return {
    state: { ...state, current },
    previous: state.current,
    decayed: state.current - current,
    advanced: false,
  };
}

/**
 * Records a completed Daily Challenge.
 *
 * Completing twice in one day does not double-advance the streak — the challenge
 * is one per day by design, and the streak counts days, not attempts.
 */
export function completeDailyChallenge(state: StreakState, today: DayKey): StreakUpdate {
  if (state.lastCompletedDay === today) {
    return { state, previous: state.current, decayed: 0, advanced: false };
  }

  const decayed = applyDecay(state, today);
  const current = decayed.state.current + 1;

  return {
    state: {
      current,
      longest: Math.max(decayed.state.longest, current),
      lastCompletedDay: today,
    },
    previous: state.current,
    decayed: decayed.decayed,
    advanced: true,
  };
}

/** True when the Daily Challenge is still outstanding today. */
export function isDailyChallengePending(state: StreakState, today: DayKey): boolean {
  return state.lastCompletedDay !== today;
}

/**
 * Days remaining before the streak starts decaying.
 *
 * Returns 1 on the day after a completion (play today and nothing is lost), and 0
 * once decay has already begun. Drives the explicit warning on the home screen —
 * loss aversion only works if the player can see the cliff coming.
 */
export function daysUntilDecay(state: StreakState, today: DayKey): number {
  if (state.lastCompletedDay === null) return 0;
  const gap = daysBetween(state.lastCompletedDay, today);
  return Math.max(0, 1 - gap + 1);
}
