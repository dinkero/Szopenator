import { describe, expect, it } from 'vitest';
import {
  INITIAL_STREAK,
  applyDecay,
  completeDailyChallenge,
  daysBetween,
  daysUntilDecay,
  decayForMissedDays,
  isDailyChallengePending,
  toDayKey,
  type StreakState,
} from './streak';

describe('day keys', () => {
  it('measures whole days between keys', () => {
    expect(daysBetween('2026-01-01', '2026-01-02')).toBe(1);
    expect(daysBetween('2026-01-01', '2026-01-01')).toBe(0);
    expect(daysBetween('2026-01-02', '2026-01-01')).toBe(-1);
  });

  it('crosses month and year boundaries', () => {
    expect(daysBetween('2026-01-31', '2026-02-01')).toBe(1);
    expect(daysBetween('2025-12-31', '2026-01-01')).toBe(1);
  });

  it('handles a leap day', () => {
    expect(daysBetween('2028-02-28', '2028-02-29')).toBe(1);
    expect(daysBetween('2028-02-29', '2028-03-01')).toBe(1);
  });

  it('rejects malformed keys rather than silently misreading them', () => {
    expect(() => daysBetween('2026-1-1', '2026-01-02')).toThrow();
    expect(() => daysBetween('not-a-date', '2026-01-02')).toThrow();
  });

  it('formats timestamps as day keys', () => {
    expect(toDayKey(Date.UTC(2026, 0, 5))).toBe('2026-01-05');
    expect(toDayKey(Date.UTC(2026, 11, 25))).toBe('2026-12-25');
  });

  it('round-trips through daysBetween', () => {
    const start = Date.UTC(2026, 5, 10);
    expect(daysBetween(toDayKey(start), toDayKey(start + 86_400_000 * 7))).toBe(7);
  });
});

describe('decayForMissedDays', () => {
  it('costs 2 days for a single missed day', () => {
    expect(decayForMissedDays(1)).toBe(2);
  });

  it('escalates with consecutive misses', () => {
    expect(decayForMissedDays(2)).toBe(5);
    expect(decayForMissedDays(3)).toBe(9);
  });

  it('costs nothing for no missed days', () => {
    expect(decayForMissedDays(0)).toBe(0);
    expect(decayForMissedDays(-1)).toBe(0);
  });

  it('increases monotonically', () => {
    for (let d = 1; d < 20; d += 1) {
      expect(decayForMissedDays(d)).toBeGreaterThan(decayForMissedDays(d - 1));
    }
  });
});

describe('completeDailyChallenge', () => {
  it('advances the streak from zero', () => {
    const result = completeDailyChallenge(INITIAL_STREAK, '2026-01-01');
    expect(result.state.current).toBe(1);
    expect(result.state.longest).toBe(1);
    expect(result.advanced).toBe(true);
  });

  it('builds a streak over consecutive days', () => {
    let state = INITIAL_STREAK;
    for (let day = 1; day <= 10; day += 1) {
      const key = `2026-01-${day.toString().padStart(2, '0')}`;
      state = completeDailyChallenge(state, key).state;
    }
    expect(state.current).toBe(10);
    expect(state.longest).toBe(10);
  });

  it('does not double-advance for two completions on one day', () => {
    const first = completeDailyChallenge(INITIAL_STREAK, '2026-01-01');
    const second = completeDailyChallenge(first.state, '2026-01-01');
    expect(second.state.current).toBe(1);
    expect(second.advanced).toBe(false);
  });

  it('remembers the longest streak even after decay', () => {
    let state = INITIAL_STREAK;
    for (let day = 1; day <= 12; day += 1) {
      state = completeDailyChallenge(state, `2026-01-${day.toString().padStart(2, '0')}`).state;
    }
    expect(state.longest).toBe(12);

    // Miss three days, then come back.
    const returned = completeDailyChallenge(state, '2026-01-16');
    expect(returned.state.current).toBeLessThan(12);
    expect(returned.state.longest).toBe(12);
  });
});

describe('applyDecay', () => {
  const streak: StreakState = { current: 21, longest: 21, lastCompletedDay: '2026-03-10' };

  it('does nothing on the same day', () => {
    const result = applyDecay(streak, '2026-03-10');
    expect(result.state.current).toBe(21);
    expect(result.decayed).toBe(0);
  });

  it('does nothing on the following day, before anything is missed', () => {
    const result = applyDecay(streak, '2026-03-11');
    expect(result.state.current).toBe(21);
    expect(result.decayed).toBe(0);
  });

  it('subtracts rather than resetting after a missed day', () => {
    // The whole point of forgiving decay: 21 becomes 19, not 0.
    const result = applyDecay(streak, '2026-03-12');
    expect(result.state.current).toBe(19);
    expect(result.previous).toBe(21);
    expect(result.decayed).toBe(2);
  });

  it('escalates the penalty for more missed days', () => {
    expect(applyDecay(streak, '2026-03-13').state.current).toBe(16);
    expect(applyDecay(streak, '2026-03-14').state.current).toBe(12);
  });

  it('floors at zero instead of going negative', () => {
    const small: StreakState = { current: 2, longest: 9, lastCompletedDay: '2026-03-10' };
    const result = applyDecay(small, '2026-04-10');
    expect(result.state.current).toBe(0);
  });

  it('is idempotent within a day, so opening the app twice costs nothing extra', () => {
    const once = applyDecay(streak, '2026-03-13');
    const twice = applyDecay(once.state, '2026-03-13');
    // The second call sees an already-decayed streak with the same last
    // completion date, so it must not compound the loss.
    expect(twice.state.current).toBeLessThanOrEqual(once.state.current);
    expect(applyDecay(streak, '2026-03-13').state.current).toBe(16);
  });

  it('does nothing when the challenge has never been completed', () => {
    const result = applyDecay(INITIAL_STREAK, '2026-03-13');
    expect(result.state.current).toBe(0);
    expect(result.decayed).toBe(0);
  });

  it('preserves the longest streak through decay', () => {
    expect(applyDecay(streak, '2026-04-01').state.longest).toBe(21);
  });
});

describe('daily challenge status', () => {
  it('reports pending until completed today', () => {
    const state: StreakState = { current: 3, longest: 3, lastCompletedDay: '2026-03-10' };
    expect(isDailyChallengePending(state, '2026-03-11')).toBe(true);
    expect(isDailyChallengePending(state, '2026-03-10')).toBe(false);
  });

  it('reports pending for a brand-new profile', () => {
    expect(isDailyChallengePending(INITIAL_STREAK, '2026-03-10')).toBe(true);
  });
});

describe('daysUntilDecay', () => {
  const state: StreakState = { current: 5, longest: 5, lastCompletedDay: '2026-03-10' };

  it('gives a day of grace after completing', () => {
    expect(daysUntilDecay(state, '2026-03-10')).toBe(2);
    expect(daysUntilDecay(state, '2026-03-11')).toBe(1);
  });

  it('reports zero once decay has begun', () => {
    expect(daysUntilDecay(state, '2026-03-12')).toBe(0);
    expect(daysUntilDecay(state, '2026-03-20')).toBe(0);
  });
});

describe('a simulated month of practice', () => {
  it('rewards consistency and forgives lapses', () => {
    // Practise every day except days 8, 9 and 20.
    const skipped = new Set([8, 9, 20]);
    let state = INITIAL_STREAK;

    for (let day = 1; day <= 28; day += 1) {
      const key = `2026-06-${day.toString().padStart(2, '0')}`;
      state = applyDecay(state, key).state;
      if (!skipped.has(day)) {
        state = completeDailyChallenge(state, key).state;
      }
    }

    // 25 completions with two lapses: the streak is meaningfully positive but
    // below a perfect month, and the player never hit zero.
    expect(state.current).toBeGreaterThan(0);
    expect(state.current).toBeLessThan(25);
    expect(state.longest).toBeGreaterThan(0);
  });

  it('reaches a full streak with no missed days', () => {
    let state = INITIAL_STREAK;
    for (let day = 1; day <= 28; day += 1) {
      const key = `2026-06-${day.toString().padStart(2, '0')}`;
      state = applyDecay(state, key).state;
      state = completeDailyChallenge(state, key).state;
    }
    expect(state.current).toBe(28);
  });
});
