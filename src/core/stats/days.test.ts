import { describe, expect, it } from 'vitest';
import {
  addDays,
  currentRun,
  dayFromIndex,
  dayIndex,
  dayLabel,
  dayRange,
  daysInMonth,
  daysPractisedWithin,
  differenceInDays,
  endOfMonth,
  endOfWeek,
  formatDayKey,
  isDayKey,
  isFirstOfMonth,
  isLeapYear,
  longestRun,
  monthKeyOf,
  monthName,
  normaliseDayKeys,
  parseDayKey,
  shortMonthName,
  startOfMonth,
  startOfWeek,
  weekdayInitials,
  weekdayOf,
} from './days';

describe('isLeapYear', () => {
  it('accepts years divisible by 4', () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2028)).toBe(true);
  });

  it('rejects century years not divisible by 400', () => {
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2100)).toBe(false);
  });

  it('accepts century years divisible by 400', () => {
    expect(isLeapYear(2000)).toBe(true);
    expect(isLeapYear(2400)).toBe(true);
  });

  it('rejects ordinary years', () => {
    expect(isLeapYear(2026)).toBe(false);
  });
});

describe('daysInMonth', () => {
  it('knows the 31-day months', () => {
    for (const month of [1, 3, 5, 7, 8, 10, 12]) {
      expect(daysInMonth(2026, month)).toBe(31);
    }
  });

  it('knows the 30-day months', () => {
    for (const month of [4, 6, 9, 11]) {
      expect(daysInMonth(2026, month)).toBe(30);
    }
  });

  it('handles February in both leap and common years', () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2024, 2)).toBe(29);
  });

  it('returns zero for a month that does not exist', () => {
    expect(daysInMonth(2026, 0)).toBe(0);
    expect(daysInMonth(2026, 13)).toBe(0);
  });
});

describe('parseDayKey', () => {
  it('parses a well-formed key', () => {
    expect(parseDayKey('2026-08-17')).toEqual({ year: 2026, month: 8, day: 17 });
  });

  it('rejects a structurally wrong string', () => {
    for (const bad of ['2026-8-17', '17-08-2026', '2026/08/17', 'today', '', '2026-08']) {
      expect(parseDayKey(bad)).toBeNull();
    }
  });

  it('rejects a non-string', () => {
    for (const bad of [null, undefined, 42, {}, [], true]) {
      expect(parseDayKey(bad)).toBeNull();
    }
  });

  it('rejects a day that does not exist', () => {
    // core/profile accepts anything matching the YYYY-MM-DD shape, so a
    // hand-edited file really can contain these.
    expect(parseDayKey('2026-02-30')).toBeNull();
    expect(parseDayKey('2025-02-29')).toBeNull();
    expect(parseDayKey('2026-04-31')).toBeNull();
    expect(parseDayKey('2026-13-01')).toBeNull();
    expect(parseDayKey('2026-00-10')).toBeNull();
    expect(parseDayKey('2026-01-00')).toBeNull();
    expect(parseDayKey('2026-01-32')).toBeNull();
  });

  it('accepts 29 February in a leap year', () => {
    expect(parseDayKey('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
  });
});

describe('isDayKey', () => {
  it('agrees with parseDayKey', () => {
    expect(isDayKey('2026-08-17')).toBe(true);
    expect(isDayKey('2026-02-30')).toBe(false);
    expect(isDayKey(20260817)).toBe(false);
  });
});

describe('formatDayKey', () => {
  it('pads month and day', () => {
    expect(formatDayKey({ year: 2026, month: 1, day: 5 })).toBe('2026-01-05');
  });

  it('round-trips through parseDayKey', () => {
    const key = '2024-02-29';
    const parsed = parseDayKey(key);
    expect(parsed).not.toBeNull();
    if (parsed !== null) expect(formatDayKey(parsed)).toBe(key);
  });

  it('throws for a day that does not exist', () => {
    expect(() => formatDayKey({ year: 2025, month: 2, day: 29 })).toThrow(/No such day/);
  });
});

describe('dayIndex and dayFromIndex', () => {
  it('anchors the epoch at zero', () => {
    expect(dayIndex('1970-01-01')).toBe(0);
    expect(dayFromIndex(0)).toBe('1970-01-01');
  });

  it('round-trips across a year boundary', () => {
    for (const day of ['2025-12-31', '2026-01-01', '2024-02-28', '2024-02-29', '2024-03-01']) {
      const index = dayIndex(day);
      expect(index).not.toBeNull();
      if (index !== null) expect(dayFromIndex(index)).toBe(day);
    }
  });

  it('returns null for an invalid key', () => {
    expect(dayIndex('2026-02-30')).toBeNull();
    expect(dayIndex(null)).toBeNull();
  });

  it('advances by exactly one per day', () => {
    const a = dayIndex('2026-08-17');
    const b = dayIndex('2026-08-18');
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    if (a !== null && b !== null) expect(b - a).toBe(1);
  });
});

describe('addDays', () => {
  it('crosses a month boundary', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
  });

  it('crosses a year boundary in both directions', () => {
    expect(addDays('2025-12-31', 1)).toBe('2026-01-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('crosses a leap day', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDays('2025-02-28', 1)).toBe('2025-03-01');
  });

  it('handles a zero delta', () => {
    expect(addDays('2026-08-17', 0)).toBe('2026-08-17');
  });

  it('handles a full year', () => {
    expect(addDays('2026-01-01', 365)).toBe('2027-01-01');
    // 2024 is a leap year, so 365 days lands one day short.
    expect(addDays('2024-01-01', 365)).toBe('2024-12-31');
  });

  it('throws for an invalid key', () => {
    expect(() => addDays('2026-02-30', 1)).toThrow(/Invalid day key/);
  });
});

describe('differenceInDays', () => {
  it('counts forwards and backwards', () => {
    expect(differenceInDays('2026-08-17', '2026-08-20')).toBe(3);
    expect(differenceInDays('2026-08-20', '2026-08-17')).toBe(-3);
    expect(differenceInDays('2026-08-17', '2026-08-17')).toBe(0);
  });

  it('spans a leap year correctly', () => {
    expect(differenceInDays('2024-01-01', '2025-01-01')).toBe(366);
    expect(differenceInDays('2026-01-01', '2027-01-01')).toBe(365);
  });

  it('returns null when either bound is invalid', () => {
    expect(differenceInDays('nope', '2026-08-17')).toBeNull();
    expect(differenceInDays('2026-08-17', '2026-02-30')).toBeNull();
  });
});

describe('weekdayOf', () => {
  it('reports Sunday as 0', () => {
    // 2026-08-16 is a Sunday.
    expect(weekdayOf('2026-08-16')).toBe(0);
    expect(weekdayOf('2026-08-17')).toBe(1);
    expect(weekdayOf('2026-08-22')).toBe(6);
  });

  it('knows the epoch was a Thursday', () => {
    expect(weekdayOf('1970-01-01')).toBe(4);
  });

  it('returns null for an invalid key', () => {
    expect(weekdayOf('2026-02-30')).toBeNull();
  });
});

describe('startOfWeek and endOfWeek', () => {
  it('starts on Monday by default', () => {
    // 2026-08-17 is a Monday.
    expect(startOfWeek('2026-08-17')).toBe('2026-08-17');
    expect(startOfWeek('2026-08-22')).toBe('2026-08-17');
    // Sunday belongs to the week that began the previous Monday.
    expect(startOfWeek('2026-08-23')).toBe('2026-08-17');
  });

  it('can start on Sunday', () => {
    expect(startOfWeek('2026-08-17', 0)).toBe('2026-08-16');
    expect(startOfWeek('2026-08-16', 0)).toBe('2026-08-16');
  });

  it('ends six days after it starts', () => {
    expect(endOfWeek('2026-08-17')).toBe('2026-08-23');
    expect(endOfWeek('2026-08-17', 0)).toBe('2026-08-22');
  });

  it('crosses a year boundary', () => {
    // 2026-01-01 is a Thursday; its Monday is in the previous year.
    expect(startOfWeek('2026-01-01')).toBe('2025-12-29');
  });
});

describe('startOfMonth and endOfMonth', () => {
  it('finds the bounds of a 31-day month', () => {
    expect(startOfMonth('2026-08-17')).toBe('2026-08-01');
    expect(endOfMonth('2026-08-17')).toBe('2026-08-31');
  });

  it('finds the bounds of February in both year types', () => {
    expect(endOfMonth('2026-02-10')).toBe('2026-02-28');
    expect(endOfMonth('2024-02-10')).toBe('2024-02-29');
  });

  it('is idempotent on a boundary day', () => {
    expect(startOfMonth('2026-08-01')).toBe('2026-08-01');
    expect(endOfMonth('2026-08-31')).toBe('2026-08-31');
  });
});

describe('isFirstOfMonth', () => {
  it('is true only on the first', () => {
    expect(isFirstOfMonth('2026-08-01')).toBe(true);
    expect(isFirstOfMonth('2026-08-02')).toBe(false);
    expect(isFirstOfMonth('2026-02-30')).toBe(false);
  });
});

describe('monthKeyOf', () => {
  it('groups by year and month', () => {
    expect(monthKeyOf('2026-08-17')).toBe('2026-08');
    expect(monthKeyOf('2026-01-01')).toBe('2026-01');
  });

  it('returns null for an invalid key', () => {
    expect(monthKeyOf('2026-02-30')).toBeNull();
  });
});

describe('month names', () => {
  it('names every month', () => {
    expect(monthName(1)).toBe('January');
    expect(monthName(12)).toBe('December');
    expect(shortMonthName(2)).toBe('Feb');
  });

  it('returns an empty string out of range', () => {
    expect(monthName(0)).toBe('');
    expect(shortMonthName(13)).toBe('');
  });
});

describe('dayLabel', () => {
  it('omits the year when it matches the reference', () => {
    expect(dayLabel('2026-08-17', '2026-01-01')).toBe('17 Aug');
  });

  it('includes the year when it differs', () => {
    expect(dayLabel('2025-12-31', '2026-01-01')).toBe('31 Dec 2025');
  });

  it('includes the year with no reference at all', () => {
    expect(dayLabel('2026-08-17')).toBe('17 Aug 2026');
  });

  it('passes an unparseable key through rather than throwing', () => {
    expect(dayLabel('2026-02-30')).toBe('2026-02-30');
  });
});

describe('weekdayInitials', () => {
  it('starts on Monday by default', () => {
    expect(weekdayInitials()).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);
  });

  it('can start on Sunday', () => {
    expect(weekdayInitials(0)).toEqual(['S', 'M', 'T', 'W', 'T', 'F', 'S']);
  });
});

describe('dayRange', () => {
  it('is inclusive of both bounds', () => {
    expect(dayRange('2026-08-17', '2026-08-19')).toEqual([
      '2026-08-17',
      '2026-08-18',
      '2026-08-19',
    ]);
  });

  it('returns a single day for equal bounds', () => {
    expect(dayRange('2026-08-17', '2026-08-17')).toEqual(['2026-08-17']);
  });

  it('returns nothing for an inverted range', () => {
    expect(dayRange('2026-08-19', '2026-08-17')).toEqual([]);
  });

  it('returns nothing for an invalid bound', () => {
    expect(dayRange('2026-02-30', '2026-03-05')).toEqual([]);
  });

  it('spans a year boundary without a gap or a duplicate', () => {
    const range = dayRange('2025-12-30', '2026-01-02');
    expect(range).toEqual(['2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02']);
  });

  it('caps its length so a corrupt bound cannot hang a render', () => {
    expect(dayRange('1970-01-01', '2100-01-01', 10)).toHaveLength(10);
  });

  it('produces exactly 366 days for a leap year', () => {
    expect(dayRange('2024-01-01', '2024-12-31')).toHaveLength(366);
    expect(dayRange('2026-01-01', '2026-12-31')).toHaveLength(365);
  });
});

describe('normaliseDayKeys', () => {
  it('sorts, de-duplicates and drops rubbish', () => {
    expect(
      normaliseDayKeys(['2026-01-13', 'not-a-day', '2026-01-13', 42, '2026-01-12', '2026-02-30'])
    ).toEqual(['2026-01-12', '2026-01-13']);
  });

  it('handles an empty list', () => {
    expect(normaliseDayKeys([])).toEqual([]);
  });

  it('sorts lexically, which is chronological for this format', () => {
    expect(normaliseDayKeys(['2026-01-02', '2025-12-31', '2026-01-10'])).toEqual([
      '2025-12-31',
      '2026-01-02',
      '2026-01-10',
    ]);
  });
});

describe('longestRun', () => {
  it('is zero for no practice at all', () => {
    expect(longestRun([])).toBe(0);
  });

  it('is one for a single day', () => {
    expect(longestRun(['2026-08-17'])).toBe(1);
  });

  it('counts a consecutive run', () => {
    expect(longestRun(['2026-08-17', '2026-08-18', '2026-08-19'])).toBe(3);
  });

  it('breaks the run on a gap', () => {
    expect(longestRun(['2026-08-17', '2026-08-18', '2026-08-20', '2026-08-21'])).toBe(2);
  });

  it('counts a run across a month boundary', () => {
    expect(longestRun(['2026-01-30', '2026-01-31', '2026-02-01', '2026-02-02'])).toBe(4);
  });

  it('counts a run across a year boundary', () => {
    expect(longestRun(['2025-12-30', '2025-12-31', '2026-01-01'])).toBe(3);
  });

  it('is unaffected by duplicates or unsorted input', () => {
    expect(longestRun(['2026-08-19', '2026-08-17', '2026-08-18', '2026-08-18'])).toBe(3);
  });
});

describe('currentRun', () => {
  it('is zero with no practice', () => {
    expect(currentRun([], '2026-08-17')).toBe(0);
  });

  it('counts a run ending today', () => {
    expect(currentRun(['2026-08-15', '2026-08-16', '2026-08-17'], '2026-08-17')).toBe(3);
  });

  it('still counts a run ending yesterday', () => {
    // Before the player has had a chance to practise today, the number must not
    // read as broken.
    expect(currentRun(['2026-08-15', '2026-08-16'], '2026-08-17')).toBe(2);
  });

  it('is zero once two days have been missed', () => {
    expect(currentRun(['2026-08-14', '2026-08-15'], '2026-08-17')).toBe(0);
  });

  it('ignores older runs', () => {
    expect(
      currentRun(['2026-07-01', '2026-07-02', '2026-07-03', '2026-08-17'], '2026-08-17')
    ).toBe(1);
  });

  it('returns zero for an invalid today', () => {
    expect(currentRun(['2026-08-17'], '2026-02-30')).toBe(0);
  });
});

describe('daysPractisedWithin', () => {
  const days = ['2026-08-01', '2026-08-15', '2026-08-16', '2026-08-17'];

  it('counts today inclusively', () => {
    expect(daysPractisedWithin(days, '2026-08-17', 3)).toBe(3);
  });

  it('excludes days outside the window', () => {
    expect(daysPractisedWithin(days, '2026-08-17', 1)).toBe(1);
  });

  it('includes everything in a wide window', () => {
    expect(daysPractisedWithin(days, '2026-08-17', 365)).toBe(4);
  });

  it('is zero for a non-positive window', () => {
    expect(daysPractisedWithin(days, '2026-08-17', 0)).toBe(0);
    expect(daysPractisedWithin(days, '2026-08-17', -7)).toBe(0);
  });

  it('is zero for an empty history', () => {
    expect(daysPractisedWithin([], '2026-08-17', 30)).toBe(0);
  });
});
