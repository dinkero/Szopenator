import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HEATMAP_DAYS,
  MAX_HEAT_LEVEL,
  buildHeatmap,
  countAttemptsByDay,
  heatLevel,
  heatmapCoaching,
  heatmapRowOf,
  summariseHeatmap,
  type Heatmap,
} from './heatmap';
import { dayRange } from './days';

const TODAY = '2026-08-17'; // a Monday

function cellFor(heatmap: Heatmap, day: string) {
  for (const week of heatmap.weeks) {
    for (const cell of week.days) {
      if (cell.day === day) return cell;
    }
  }
  return undefined;
}

function allCells(heatmap: Heatmap) {
  return heatmap.weeks.flatMap((week) => week.days);
}

describe('countAttemptsByDay', () => {
  it('counts nothing for an empty log', () => {
    expect(countAttemptsByDay([]).size).toBe(0);
  });

  it('counts repeated attempts on one day', () => {
    const counts = countAttemptsByDay([
      { day: '2026-08-17' },
      { day: '2026-08-17' },
      { day: '2026-08-16' },
    ]);
    expect(counts.get('2026-08-17')).toBe(2);
    expect(counts.get('2026-08-16')).toBe(1);
  });

  it('drops entries whose day is not a real calendar day', () => {
    const counts = countAttemptsByDay([
      { day: '2026-02-30' },
      { day: 'yesterday' },
      { day: '2026-08-17' },
    ]);
    expect(counts.size).toBe(1);
    expect(counts.get('2026-08-17')).toBe(1);
  });
});

describe('heatLevel', () => {
  it('is zero only for no practice', () => {
    expect(heatLevel(0, 10)).toBe(0);
    expect(heatLevel(-3, 10)).toBe(0);
  });

  it('never renders a practised day as nothing', () => {
    // Showing up is the behaviour the calendar reinforces.
    expect(heatLevel(1, 100)).toBeGreaterThanOrEqual(1);
  });

  it('gives a single-attempt-a-day player full intensity', () => {
    // Otherwise a perfectly consistent player sees a uniformly dim calendar.
    expect(heatLevel(1, 1)).toBe(1);
  });

  it('scales to the busiest day', () => {
    expect(heatLevel(4, 4)).toBe(MAX_HEAT_LEVEL);
    expect(heatLevel(2, 4)).toBe(2);
    expect(heatLevel(1, 4)).toBe(1);
  });

  it('caps at the maximum level even if attempts exceed the busiest', () => {
    expect(heatLevel(50, 4)).toBe(MAX_HEAT_LEVEL);
  });
});

describe('buildHeatmap', () => {
  it('produces whole weeks of exactly seven cells', () => {
    const heatmap = buildHeatmap(TODAY, { days: 30 });
    expect(heatmap.weeks.length).toBeGreaterThan(0);
    for (const week of heatmap.weeks) {
      expect(week.days).toHaveLength(7);
    }
  });

  it('handles a brand-new player with nothing at all', () => {
    const heatmap = buildHeatmap(TODAY);
    expect(heatmap.totalAttempts).toBe(0);
    expect(heatmap.practisedDayCount).toBe(0);
    expect(heatmap.busiestDayAttempts).toBe(0);
    // The grid still renders — an empty calendar is the invitation.
    expect(allCells(heatmap).length).toBeGreaterThan(0);
    expect(allCells(heatmap).every((cell) => cell.level === 0)).toBe(true);
  });

  it('handles a single day of practice', () => {
    const heatmap = buildHeatmap(TODAY, { practiceDays: [TODAY] });
    expect(heatmap.practisedDayCount).toBe(1);
    expect(heatmap.totalAttempts).toBe(1);
    expect(cellFor(heatmap, TODAY)?.level).toBe(1);
  });

  it('covers the requested window exactly', () => {
    const heatmap = buildHeatmap(TODAY, { days: 30 });
    expect(heatmap.to).toBe(TODAY);
    expect(heatmap.from).toBe('2026-07-19');
    expect(allCells(heatmap).filter((cell) => cell.inRange)).toHaveLength(30);
  });

  it('defaults to the standard window length', () => {
    const heatmap = buildHeatmap(TODAY);
    expect(allCells(heatmap).filter((cell) => cell.inRange)).toHaveLength(DEFAULT_HEATMAP_DAYS);
  });

  it('marks padding cells out of range rather than as zero-practice days', () => {
    // 2026-08-17 is a Monday, so a Monday-start week needs no trailing padding
    // but the leading week does.
    const heatmap = buildHeatmap(TODAY, { from: '2026-08-12', to: '2026-08-17' });
    const first = heatmap.weeks[0];
    expect(first).toBeDefined();
    // Week starting Monday 2026-08-10: Mon and Tue precede the range.
    expect(first?.days[0]?.day).toBe('2026-08-10');
    expect(first?.days[0]?.inRange).toBe(false);
    expect(first?.days[2]?.day).toBe('2026-08-12');
    expect(first?.days[2]?.inRange).toBe(true);
  });

  it('places days in the row their weekday demands', () => {
    const heatmap = buildHeatmap(TODAY, { days: 14 });
    for (const week of heatmap.weeks) {
      week.days.forEach((cell, row) => {
        expect(heatmapRowOf(cell.day, heatmap.weekStartsOn)).toBe(row);
      });
    }
  });

  it('starts every column on the configured week start', () => {
    const monday = buildHeatmap(TODAY, { days: 21, weekStartsOn: 1 });
    expect(monday.weeks.every((week) => week.startDay.endsWith(''))).toBe(true);
    // Every column's first cell is a Monday, so its row index is 0.
    for (const week of monday.weeks) {
      expect(heatmapRowOf(week.startDay, 1)).toBe(0);
    }

    const sunday = buildHeatmap(TODAY, { days: 21, weekStartsOn: 0 });
    for (const week of sunday.weeks) {
      expect(heatmapRowOf(week.startDay, 0)).toBe(0);
    }
    // The two layouts genuinely differ, so the option is not being ignored.
    expect(sunday.weeks[0]?.startDay).not.toBe(monday.weeks[0]?.startDay);
  });

  it('puts the first of a month in the right row when it lands on a Sunday', () => {
    // 2026-11-01 is a Sunday. With a Monday-start week it must be the *last*
    // row of its column, not the first — the classic off-by-one.
    const heatmap = buildHeatmap('2026-11-30', { from: '2026-11-01', to: '2026-11-30' });
    const cell = cellFor(heatmap, '2026-11-01');
    expect(cell?.inRange).toBe(true);
    expect(heatmapRowOf('2026-11-01', 1)).toBe(6);
    expect(heatmap.weeks[0]?.days[6]?.day).toBe('2026-11-01');
  });

  it('marks today and nothing else as today', () => {
    const heatmap = buildHeatmap(TODAY, { days: 30 });
    const todayCells = allCells(heatmap).filter((cell) => cell.isToday);
    expect(todayCells).toHaveLength(1);
    expect(todayCells[0]?.day).toBe(TODAY);
  });

  it('marks trailing padding days as future', () => {
    // Wednesday: the rest of its week has not happened yet.
    const heatmap = buildHeatmap('2026-08-19', { days: 7 });
    expect(cellFor(heatmap, '2026-08-20')?.isFuture).toBe(true);
    expect(cellFor(heatmap, '2026-08-20')?.inRange).toBe(false);
    expect(cellFor(heatmap, '2026-08-19')?.isFuture).toBe(false);
  });

  it('spans a month boundary without losing or duplicating a day', () => {
    const heatmap = buildHeatmap('2026-09-05', { from: '2026-08-25', to: '2026-09-05' });
    const inRange = allCells(heatmap).filter((cell) => cell.inRange);
    expect(inRange.map((cell) => cell.day)).toEqual(dayRange('2026-08-25', '2026-09-05'));
  });

  it('spans a year boundary without losing or duplicating a day', () => {
    const heatmap = buildHeatmap('2026-01-05', { from: '2025-12-20', to: '2026-01-05' });
    const inRange = allCells(heatmap).filter((cell) => cell.inRange);
    expect(inRange.map((cell) => cell.day)).toEqual(dayRange('2025-12-20', '2026-01-05'));
    expect(new Set(inRange.map((cell) => cell.day)).size).toBe(inRange.length);
  });

  it('includes a leap day in range', () => {
    const heatmap = buildHeatmap('2024-03-05', { from: '2024-02-20', to: '2024-03-05' });
    expect(cellFor(heatmap, '2024-02-29')?.inRange).toBe(true);
  });

  it('handles a gap of months between practice days', () => {
    const heatmap = buildHeatmap(TODAY, {
      days: 400,
      practiceDays: ['2025-09-01', '2026-08-17'],
    });
    expect(heatmap.practisedDayCount).toBe(2);
    expect(cellFor(heatmap, '2025-09-01')?.level).toBe(1);
    expect(cellFor(heatmap, '2026-01-15')?.level).toBe(0);
  });

  it('counts a day with many attempts as the busiest', () => {
    const attempts = new Map([
      ['2026-08-17', 11],
      ['2026-08-16', 2],
    ]);
    const heatmap = buildHeatmap(TODAY, { attemptsByDay: attempts, days: 30 });

    expect(heatmap.busiestDayAttempts).toBe(11);
    expect(heatmap.totalAttempts).toBe(13);
    expect(cellFor(heatmap, '2026-08-17')?.level).toBe(MAX_HEAT_LEVEL);
    expect(cellFor(heatmap, '2026-08-16')?.level).toBe(1);
  });

  it('keeps a practice day that has aged out of the attempt log', () => {
    // practiceDays is the long memory; the log is capped.
    const heatmap = buildHeatmap(TODAY, {
      days: 30,
      attemptsByDay: new Map([['2026-08-17', 3]]),
      practiceDays: ['2026-08-01', '2026-08-17'],
    });
    expect(cellFor(heatmap, '2026-08-01')?.attempts).toBe(1);
    expect(cellFor(heatmap, '2026-08-17')?.attempts).toBe(3);
    expect(heatmap.practisedDayCount).toBe(2);
  });

  it('prefers the logged attempt count over the practice-day fallback', () => {
    const heatmap = buildHeatmap(TODAY, {
      days: 7,
      attemptsByDay: new Map([[TODAY, 4]]),
      practiceDays: [TODAY],
    });
    expect(cellFor(heatmap, TODAY)?.attempts).toBe(4);
  });

  it('ignores attempts and practice days outside the window', () => {
    const heatmap = buildHeatmap(TODAY, {
      days: 7,
      attemptsByDay: new Map([['2025-01-01', 20]]),
      practiceDays: ['2025-01-01'],
    });
    expect(heatmap.totalAttempts).toBe(0);
    expect(heatmap.busiestDayAttempts).toBe(0);
  });

  it('drops malformed practice days rather than charting them', () => {
    const heatmap = buildHeatmap(TODAY, {
      days: 30,
      practiceDays: ['2026-02-30', 'whenever', '', TODAY, TODAY],
    });
    expect(heatmap.practisedDayCount).toBe(1);
  });

  it('degrades to an empty grid for an invalid today', () => {
    const heatmap = buildHeatmap('2026-02-30', { practiceDays: ['2026-02-14'] });
    expect(heatmap.weeks).toEqual([]);
    expect(heatmap.totalAttempts).toBe(0);
  });

  it('degrades to an empty grid for an inverted range', () => {
    const heatmap = buildHeatmap(TODAY, { from: '2026-08-17', to: '2026-08-01' });
    expect(heatmap.weeks).toEqual([]);
  });

  it('handles a one-day window', () => {
    const heatmap = buildHeatmap(TODAY, { days: 1, practiceDays: [TODAY] });
    expect(allCells(heatmap).filter((cell) => cell.inRange)).toHaveLength(1);
    expect(heatmap.weeks).toHaveLength(1);
  });

  it('treats a non-positive window as one day rather than producing nothing', () => {
    expect(allCells(buildHeatmap(TODAY, { days: 0 })).filter((c) => c.inRange)).toHaveLength(1);
    expect(allCells(buildHeatmap(TODAY, { days: -30 })).filter((c) => c.inRange)).toHaveLength(1);
  });
});

describe('heatmap month labels', () => {
  it('labels each month once, in order', () => {
    const heatmap = buildHeatmap(TODAY, { from: '2026-06-15', to: '2026-08-17' });
    const labels = heatmap.monthLabels.map((label) => label.label);

    expect(labels).toEqual(['Jun', 'Jul', 'Aug']);
    expect(new Set(heatmap.monthLabels.map((l) => l.monthKey)).size).toBe(3);
  });

  it('places each label on a column that actually contains that month', () => {
    const heatmap = buildHeatmap(TODAY, { from: '2026-05-01', to: '2026-08-17' });

    for (const label of heatmap.monthLabels) {
      const week = heatmap.weeks[label.weekIndex];
      expect(week).toBeDefined();
      const months = (week?.days ?? [])
        .filter((cell) => cell.inRange)
        .map((cell) => cell.day.slice(0, 7));
      expect(months).toContain(label.monthKey);
    }
  });

  it('labels a single-month window once', () => {
    const heatmap = buildHeatmap('2026-08-31', { from: '2026-08-01', to: '2026-08-31' });
    expect(heatmap.monthLabels.map((l) => l.label)).toEqual(['Aug']);
  });

  it('carries the year in the month key across a year boundary', () => {
    const heatmap = buildHeatmap('2026-01-15', { from: '2025-12-01', to: '2026-01-15' });
    expect(heatmap.monthLabels.map((l) => l.monthKey)).toEqual(['2025-12', '2026-01']);
    expect(heatmap.monthLabels.map((l) => l.label)).toEqual(['Dec', 'Jan']);
  });
});

describe('summariseHeatmap', () => {
  it('reports zeros for an empty calendar without dividing by zero', () => {
    const summary = summariseHeatmap(buildHeatmap(TODAY, { days: 30 }));

    expect(summary.practisedDayCount).toBe(0);
    expect(summary.meanAttemptsPerActiveDay).toBe(0);
    expect(summary.consistency).toBe(0);
    expect(summary.windowDays).toBe(30);
  });

  it('averages over active days, not over the whole window', () => {
    // Averaging over the window would report a thin week as "0.2 a day", which
    // tells the player nothing useful.
    const heatmap = buildHeatmap(TODAY, {
      days: 30,
      attemptsByDay: new Map([
        ['2026-08-17', 4],
        ['2026-08-16', 2],
      ]),
    });
    const summary = summariseHeatmap(heatmap);

    expect(summary.practisedDayCount).toBe(2);
    expect(summary.totalAttempts).toBe(6);
    expect(summary.meanAttemptsPerActiveDay).toBe(3);
    expect(summary.consistency).toBeCloseTo(2 / 30, 10);
  });

  it('reports full consistency for a fully practised window', () => {
    const summary = summariseHeatmap(
      buildHeatmap(TODAY, { days: 7, practiceDays: dayRange('2026-08-11', '2026-08-17') })
    );
    expect(summary.consistency).toBe(1);
  });

  it('reports zero for a degraded grid', () => {
    // An unusable `today` leaves no window to measure, so every figure is zero
    // rather than a fabricated one-day window.
    const summary = summariseHeatmap(buildHeatmap('2026-02-30'));
    expect(summary.windowDays).toBe(0);
    expect(summary.consistency).toBe(0);
    expect(summary.practisedDayCount).toBe(0);
  });
});

describe('heatmapCoaching', () => {
  const summaryFor = (options: Parameters<typeof buildHeatmap>[1]) =>
    summariseHeatmap(buildHeatmap(TODAY, options));

  it('invites a brand-new player rather than reporting nothing', () => {
    const message = heatmapCoaching(summaryFor({ days: 30 }));
    expect(message).toMatch(/first square/i);
  });

  it('encourages after a single day', () => {
    expect(heatmapCoaching(summaryFor({ days: 30, practiceDays: [TODAY] }))).toMatch(/tomorrow/i);
  });

  it('names a habit when practice is dense', () => {
    const message = heatmapCoaching(
      summaryFor({ days: 7, practiceDays: dayRange('2026-08-11', '2026-08-17') })
    );
    expect(message).toMatch(/habit/i);
  });

  it('never scolds a thin week', () => {
    const messages = [
      heatmapCoaching(summaryFor({ days: 30 })),
      heatmapCoaching(summaryFor({ days: 30, practiceDays: [TODAY] })),
      heatmapCoaching(summaryFor({ days: 30, practiceDays: ['2026-08-01', '2026-08-17'] })),
      heatmapCoaching(summaryFor({ days: 30, practiceDays: dayRange('2026-08-01', '2026-08-17') })),
    ];

    for (const message of messages) {
      expect(message).not.toMatch(/wrong|fail|lazy|should have|bad|only|behind|poor/i);
      expect(message.length).toBeGreaterThan(0);
    }
  });
});
