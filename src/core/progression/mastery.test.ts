import { describe, expect, it } from 'vitest';
import {
  MASTERY_REQUIREMENTS,
  MAX_STALENESS_DAYS,
  bestTier,
  cellId,
  emptyCell,
  incompleteCells,
  isTierUpgrade,
  priorityScore,
  recordAttempt,
  selectQuestCells,
  stalenessDays,
  summariseMastery,
  tierForAttempt,
  type AttemptSummary,
  type MasteryCell,
} from './mastery';

const TODAY = '2026-05-20';

function attempt(overrides: Partial<AttemptSummary> = {}): AttemptSummary {
  return { grade: 'B', bpm: 80, composite: 85, evenness: 80, ...overrides };
}

describe('tierForAttempt', () => {
  it('awards bronze for a B grade at a slow tempo', () => {
    expect(tierForAttempt(attempt({ grade: 'B', bpm: 80 }))).toBe('bronze');
  });

  it('awards silver for an A grade at 100bpm or above', () => {
    expect(tierForAttempt(attempt({ grade: 'A', bpm: 100 }))).toBe('silver');
    expect(tierForAttempt(attempt({ grade: 'S', bpm: 110 }))).toBe('silver');
  });

  it('awards gold only for an S grade at 120bpm with high evenness', () => {
    expect(tierForAttempt(attempt({ grade: 'S', bpm: 120, evenness: 85 }))).toBe('gold');
  });

  it('withholds gold when evenness falls short, however fast and accurate', () => {
    // Gold certifies control, not just speed.
    expect(tierForAttempt(attempt({ grade: 'S', bpm: 120, evenness: 84 }))).toBe('silver');
  });

  it('withholds gold below the top tempo', () => {
    expect(tierForAttempt(attempt({ grade: 'S', bpm: 110, evenness: 95 }))).toBe('silver');
  });

  it('awards nothing for a failing grade', () => {
    expect(tierForAttempt(attempt({ grade: 'D', bpm: 120, evenness: 95 }))).toBe('none');
    expect(tierForAttempt(attempt({ grade: 'C', bpm: 60 }))).toBe('none');
  });

  it('checks tiers highest-first so a gold pass is never reported as bronze', () => {
    const gold = attempt({ grade: 'S', bpm: 120, evenness: 90 });
    expect(tierForAttempt(gold)).toBe('gold');
  });

  it('matches the published requirements', () => {
    expect(MASTERY_REQUIREMENTS.bronze.maxBpm).toBe(80);
    expect(MASTERY_REQUIREMENTS.silver.minBpm).toBe(100);
    expect(MASTERY_REQUIREMENTS.gold.bpm).toBe(120);
    expect(MASTERY_REQUIREMENTS.gold.minEvenness).toBe(85);
  });
});

describe('tier ranking', () => {
  it('ranks tiers in order', () => {
    expect(isTierUpgrade('none', 'bronze')).toBe(true);
    expect(isTierUpgrade('bronze', 'silver')).toBe(true);
    expect(isTierUpgrade('silver', 'gold')).toBe(true);
    expect(isTierUpgrade('gold', 'silver')).toBe(false);
    expect(isTierUpgrade('bronze', 'bronze')).toBe(false);
  });

  it('keeps the better of two tiers', () => {
    expect(bestTier('bronze', 'gold')).toBe('gold');
    expect(bestTier('gold', 'none')).toBe('gold');
  });
});

describe('recordAttempt', () => {
  it('seeds the rolling mean with the first attempt', () => {
    const cell = recordAttempt(emptyCell('c'), attempt({ composite: 78 }), TODAY);
    expect(cell.meanComposite).toBe(78);
    expect(cell.attempts).toBe(1);
  });

  it('weights recent form over old attempts', () => {
    // A player who has improved should not be scheduled as weak forever.
    let cell = recordAttempt(emptyCell('c'), attempt({ composite: 40 }), TODAY);
    for (let i = 0; i < 10; i += 1) {
      cell = recordAttempt(cell, attempt({ composite: 95 }), TODAY);
    }
    expect(cell.meanComposite).toBeGreaterThan(90);
  });

  it('never lowers an earned tier', () => {
    // Mastery once earned is not lost to a bad day.
    let cell = recordAttempt(
      emptyCell('c'),
      attempt({ grade: 'S', bpm: 120, evenness: 90 }),
      TODAY
    );
    expect(cell.tier).toBe('gold');
    cell = recordAttempt(cell, attempt({ grade: 'D', bpm: 60, evenness: 10 }), TODAY);
    expect(cell.tier).toBe('gold');
  });

  it('tracks the best passing tempo', () => {
    let cell = recordAttempt(emptyCell('c'), attempt({ grade: 'B', bpm: 90 }), TODAY);
    expect(cell.bestBpm).toBe(90);
    // A failing attempt at a higher tempo does not count as a pass.
    cell = recordAttempt(cell, attempt({ grade: 'D', bpm: 120 }), TODAY);
    expect(cell.bestBpm).toBe(90);
    cell = recordAttempt(cell, attempt({ grade: 'A', bpm: 110 }), TODAY);
    expect(cell.bestBpm).toBe(110);
  });

  it('records the practice day', () => {
    const cell = recordAttempt(emptyCell('c'), attempt(), TODAY);
    expect(cell.lastPracticedDay).toBe(TODAY);
  });

  it('counts attempts', () => {
    let cell = emptyCell('c');
    for (let i = 0; i < 5; i += 1) cell = recordAttempt(cell, attempt(), TODAY);
    expect(cell.attempts).toBe(5);
  });

  it('preserves the cell id', () => {
    expect(recordAttempt(emptyCell('scaleRunner:0:right'), attempt(), TODAY).id).toBe(
      'scaleRunner:0:right'
    );
  });
});

describe('stalenessDays', () => {
  it('treats never-practised cells as maximally stale so new material surfaces', () => {
    expect(stalenessDays(emptyCell('c'), TODAY)).toBe(MAX_STALENESS_DAYS);
  });

  it('measures days since the last attempt', () => {
    const cell = recordAttempt(emptyCell('c'), attempt(), '2026-05-15');
    expect(stalenessDays(cell, '2026-05-20')).toBe(5);
  });

  it('is zero on the day of practice', () => {
    const cell = recordAttempt(emptyCell('c'), attempt(), TODAY);
    expect(stalenessDays(cell, TODAY)).toBe(0);
  });

  it('caps so an ancient cell does not dwarf everything else', () => {
    const cell = recordAttempt(emptyCell('c'), attempt(), '2020-01-01');
    expect(stalenessDays(cell, TODAY)).toBe(MAX_STALENESS_DAYS);
  });
});

describe('priorityScore', () => {
  it('ranks a weak stale cell above a strong fresh one', () => {
    const weakStale = recordAttempt(emptyCell('weak'), attempt({ composite: 40 }), '2026-04-20');
    const strongFresh = recordAttempt(emptyCell('strong'), attempt({ composite: 98 }), TODAY);
    expect(priorityScore(weakStale, TODAY)).toBeGreaterThan(priorityScore(strongFresh, TODAY));
  });

  it('ranks a weak cell above a strong one when both were practised today', () => {
    const weak = recordAttempt(emptyCell('weak'), attempt({ composite: 45 }), TODAY);
    const strong = recordAttempt(emptyCell('strong'), attempt({ composite: 99 }), TODAY);
    expect(priorityScore(weak, TODAY)).toBeGreaterThan(priorityScore(strong, TODAY));
  });

  it('does not let a mastered cell float up on staleness alone', () => {
    // This is why the score multiplies staleness by weakness instead of summing.
    const masteredOld = recordAttempt(emptyCell('m'), attempt({ composite: 100 }), '2020-01-01');
    const weakRecent = recordAttempt(emptyCell('w'), attempt({ composite: 50 }), TODAY);
    expect(priorityScore(weakRecent, TODAY)).toBeGreaterThan(priorityScore(masteredOld, TODAY));
  });

  it('is never negative', () => {
    const perfect = recordAttempt(emptyCell('p'), attempt({ composite: 100 }), TODAY);
    expect(priorityScore(perfect, TODAY)).toBeGreaterThanOrEqual(0);
  });
});

describe('selectQuestCells', () => {
  function grid(): MasteryCell[] {
    return [
      recordAttempt(emptyCell('a'), attempt({ composite: 30 }), '2026-04-01'),
      recordAttempt(emptyCell('b'), attempt({ composite: 60 }), '2026-05-10'),
      recordAttempt(emptyCell('c'), attempt({ composite: 95 }), TODAY),
      recordAttempt(emptyCell('d'), attempt({ composite: 99 }), TODAY),
      emptyCell('e'),
    ];
  }

  it('returns the requested number of cells', () => {
    expect(selectQuestCells(grid(), { count: 2, today: TODAY })).toHaveLength(2);
  });

  it('prefers weak, neglected cells', () => {
    const picked = selectQuestCells(grid(), { count: 2, today: TODAY, jitter: 0 });
    expect(picked.map((c) => c.id)).toContain('a');
  });

  it('avoids the strongest cells when weaker ones exist', () => {
    const picked = selectQuestCells(grid(), { count: 2, today: TODAY, jitter: 0 });
    expect(picked.map((c) => c.id)).not.toContain('d');
  });

  it('is deterministic when given a fixed random source', () => {
    const options = { count: 3, today: TODAY, random: () => 0.5 };
    const first = selectQuestCells(grid(), options).map((c) => c.id);
    const second = selectQuestCells(grid(), options).map((c) => c.id);
    expect(first).toEqual(second);
  });

  it('varies the order with jitter so sessions never feel mechanical', () => {
    // Guards against the autopilot trap of a fixed practice order.
    const cells = Array.from({ length: 12 }, (_, i) =>
      recordAttempt(emptyCell(`cell-${i}`), attempt({ composite: 70 }), '2026-05-01')
    );
    let random = 0;
    const orderings = new Set<string>();
    for (let run = 0; run < 8; run += 1) {
      random = run;
      let calls = 0;
      const picked = selectQuestCells(cells, {
        count: 4,
        today: TODAY,
        jitter: 0.9,
        random: () => {
          calls += 1;
          return ((random * 7 + calls * 13) % 10) / 10;
        },
      });
      orderings.add(picked.map((c) => c.id).join(','));
    }
    expect(orderings.size).toBeGreaterThan(1);
  });

  it('never returns a fully mastered cell ahead of a neglected one, even with jitter', () => {
    const mastered = recordAttempt(emptyCell('gold'), attempt({ composite: 100 }), TODAY);
    const neglected = emptyCell('new');
    for (let i = 0; i < 20; i += 1) {
      const picked = selectQuestCells([mastered, neglected], {
        count: 1,
        today: TODAY,
        jitter: 0.5,
        random: () => i / 20,
      });
      expect(picked[0]?.id).toBe('new');
    }
  });

  it('handles degenerate input', () => {
    expect(selectQuestCells([], { count: 3, today: TODAY })).toEqual([]);
    expect(selectQuestCells(grid(), { count: 0, today: TODAY })).toEqual([]);
    expect(selectQuestCells(grid(), { count: -1, today: TODAY })).toEqual([]);
  });

  it('returns everything when asked for more cells than exist', () => {
    expect(selectQuestCells(grid(), { count: 99, today: TODAY })).toHaveLength(5);
  });
});

describe('grid summary', () => {
  it('counts each tier', () => {
    const cells: MasteryCell[] = [
      recordAttempt(emptyCell('a'), attempt({ grade: 'S', bpm: 120, evenness: 90 }), TODAY),
      recordAttempt(emptyCell('b'), attempt({ grade: 'A', bpm: 100 }), TODAY),
      recordAttempt(emptyCell('c'), attempt({ grade: 'B', bpm: 70 }), TODAY),
      emptyCell('d'),
    ];
    const summary = summariseMastery(cells);
    expect(summary.total).toBe(4);
    expect(summary.gold).toBe(1);
    expect(summary.silver).toBe(1);
    expect(summary.bronze).toBe(1);
    expect(summary.none).toBe(1);
    expect(summary.goldFraction).toBe(0.25);
  });

  it('handles an empty grid without dividing by zero', () => {
    const summary = summariseMastery([]);
    expect(summary.total).toBe(0);
    expect(summary.goldFraction).toBe(0);
  });

  it('lists cells that still need work', () => {
    const cells: MasteryCell[] = [
      recordAttempt(emptyCell('gold'), attempt({ grade: 'S', bpm: 120, evenness: 90 }), TODAY),
      emptyCell('todo'),
    ];
    expect(incompleteCells(cells).map((c) => c.id)).toEqual(['todo']);
  });
});

describe('cellId', () => {
  it('builds stable ids from coordinates', () => {
    expect(cellId('scaleRunner', 0, 'right')).toBe('scaleRunner:0:right');
    expect(cellId('scaleRunner', 10, 'left')).toBe('scaleRunner:10:left');
  });

  it('produces a distinct id per grid coordinate', () => {
    const ids = new Set<string>();
    for (let tonic = 0; tonic < 12; tonic += 1) {
      for (const hand of ['right', 'left']) {
        ids.add(cellId('scaleRunner', tonic, hand));
      }
    }
    expect(ids.size).toBe(24);
  });
});
