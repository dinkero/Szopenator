import { describe, expect, it } from 'vitest';
import {
  KEY_SERIES_MAX_POINTS,
  buildKeyProgress,
  keyCoverageCoaching,
  parseCellCoordinates,
  summariseKeyCoverage,
  type KeyAttempt,
} from './keyProgress';
import { circleOfFifths } from '../theory/scale';
import type { MasteryCell } from '../progression/mastery';

function attempt(overrides: Partial<KeyAttempt> = {}): KeyAttempt {
  return {
    day: '2026-08-17',
    at: '2026-08-17T19:00:00.000Z',
    cellId: 'scaleRunner:0:right',
    composite: 85,
    bpm: 90,
    evenness: 80,
    accuracy: 95,
    grade: 'B',
    ...overrides,
  };
}

function cell(overrides: Partial<MasteryCell> = {}): MasteryCell {
  return {
    id: 'scaleRunner:0:right',
    tier: 'none',
    meanComposite: 0,
    attempts: 0,
    lastPracticedDay: null,
    bestBpm: 0,
    ...overrides,
  };
}

const rowFor = (rows: ReturnType<typeof buildKeyProgress>, tonic: number) =>
  rows.find((row) => row.tonic === tonic);

describe('parseCellCoordinates', () => {
  it('parses a well-formed id', () => {
    expect(parseCellCoordinates('scaleRunner:10:left')).toEqual({
      drillId: 'scaleRunner',
      tonic: 10,
      hand: 'left',
    });
  });

  it('rejects a wrong number of segments', () => {
    expect(parseCellCoordinates('scaleRunner:0')).toBeNull();
    expect(parseCellCoordinates('scaleRunner:0:right:extra')).toBeNull();
    expect(parseCellCoordinates('')).toBeNull();
  });

  it('rejects a tonic outside 0-11', () => {
    expect(parseCellCoordinates('scaleRunner:12:right')).toBeNull();
    expect(parseCellCoordinates('scaleRunner:-1:right')).toBeNull();
    expect(parseCellCoordinates('scaleRunner:x:right')).toBeNull();
  });

  it('rejects an unknown hand rather than defaulting to one', () => {
    // Defaulting would file a left-hand attempt under the right hand.
    expect(parseCellCoordinates('scaleRunner:0:both')).toBeNull();
    expect(parseCellCoordinates('scaleRunner:0:')).toBeNull();
  });

  it('rejects an empty drill id', () => {
    expect(parseCellCoordinates(':0:right')).toBeNull();
  });
});

describe('buildKeyProgress', () => {
  it('always returns all 12 keys, even for a brand-new player', () => {
    const rows = buildKeyProgress([]);
    expect(rows).toHaveLength(12);
    expect(rows.every((row) => row.attempts === 0)).toBe(true);
    expect(rows.every((row) => row.meanComposite === null)).toBe(true);
  });

  it('returns keys in circle-of-fifths order', () => {
    expect(buildKeyProgress([]).map((row) => row.tonic)).toEqual(circleOfFifths());
  });

  it('labels keys with their contextual spelling', () => {
    const names = buildKeyProgress([]).map((row) => row.keyName);

    // Bb, not A#. Eb, not D#. This is the enharmonic rule, not a preference.
    expect(names).toContain('Bb');
    expect(names).toContain('Eb');
    expect(names).toContain('Ab');
    expect(names).toContain('F#');
    expect(names).not.toContain('A#');
    expect(names).not.toContain('D#');
  });

  it('never uses the Polish H for B natural', () => {
    expect(buildKeyProgress([]).map((row) => row.keyName)).not.toContain('H');
  });

  it('files attempts under the key their cell id names', () => {
    const rows = buildKeyProgress([
      attempt({ cellId: 'scaleRunner:0:right', composite: 80 }),
      attempt({ cellId: 'scaleRunner:7:right', composite: 90 }),
    ]);

    expect(rowFor(rows, 0)?.attempts).toBe(1);
    expect(rowFor(rows, 0)?.meanComposite).toBe(80);
    expect(rowFor(rows, 7)?.meanComposite).toBe(90);
    expect(rowFor(rows, 5)?.attempts).toBe(0);
  });

  it('combines both hands by default', () => {
    const rows = buildKeyProgress([
      attempt({ cellId: 'scaleRunner:0:right', composite: 80 }),
      attempt({ cellId: 'scaleRunner:0:left', composite: 90 }),
    ]);
    expect(rowFor(rows, 0)?.attempts).toBe(2);
    expect(rowFor(rows, 0)?.meanComposite).toBe(85);
  });

  it('can filter to one hand', () => {
    const rows = buildKeyProgress(
      [
        attempt({ cellId: 'scaleRunner:0:right', composite: 80 }),
        attempt({ cellId: 'scaleRunner:0:left', composite: 90 }),
      ],
      [],
      { hand: 'left' }
    );
    expect(rowFor(rows, 0)?.attempts).toBe(1);
    expect(rowFor(rows, 0)?.meanComposite).toBe(90);
  });

  it('can filter to one drill', () => {
    const rows = buildKeyProgress(
      [
        attempt({ cellId: 'scaleRunner:0:right', composite: 80 }),
        attempt({ cellId: 'chordQuest:0:right', composite: 40 }),
      ],
      [],
      { drillId: 'scaleRunner' }
    );
    expect(rowFor(rows, 0)?.attempts).toBe(1);
    expect(rowFor(rows, 0)?.meanComposite).toBe(80);
  });

  it('drops attempts whose cell id cannot be parsed', () => {
    const rows = buildKeyProgress([
      attempt({ cellId: 'garbage' }),
      attempt({ cellId: 'scaleRunner:99:right' }),
      attempt({ cellId: 'scaleRunner:0:right' }),
    ]);
    expect(rows.reduce((total, row) => total + row.attempts, 0)).toBe(1);
  });

  it('orders the series by timestamp, not by arrival', () => {
    const rows = buildKeyProgress([
      attempt({ at: '2026-08-17T20:00:00.000Z', composite: 90 }),
      attempt({ at: '2026-08-17T18:00:00.000Z', composite: 70 }),
      attempt({ at: '2026-08-17T19:00:00.000Z', composite: 80 }),
    ]);
    expect(rowFor(rows, 0)?.series).toEqual([70, 80, 90]);
  });

  it('reports best composite and best bpm', () => {
    const rows = buildKeyProgress([
      attempt({ composite: 70, bpm: 80 }),
      attempt({ composite: 94, bpm: 110 }),
    ]);
    expect(rowFor(rows, 0)?.bestComposite).toBe(94);
    expect(rowFor(rows, 0)?.bestBpm).toBe(110);
  });

  it('handles a single attempt without claiming a trend', () => {
    const rows = buildKeyProgress([attempt({ composite: 88 })]);
    const row = rowFor(rows, 0);

    expect(row?.attempts).toBe(1);
    expect(row?.meanComposite).toBe(88);
    expect(row?.series).toEqual([88]);
    expect(row?.smoothed).toEqual([88]);
    expect(row?.trend).toBe('flat');
    expect(row?.trendConfident).toBe(false);
  });

  it('detects improvement over enough attempts', () => {
    const rows = buildKeyProgress(
      [60, 66, 84, 92].map((composite, i) =>
        attempt({ composite, at: `2026-08-1${i + 1}T19:00:00.000Z` })
      )
    );
    expect(rowFor(rows, 0)?.trend).toBe('up');
    expect(rowFor(rows, 0)?.trendConfident).toBe(true);
  });

  it('averages evenness and accuracy', () => {
    const rows = buildKeyProgress([
      attempt({ evenness: 70, accuracy: 90 }),
      attempt({ evenness: 90, accuracy: 100 }),
    ]);
    expect(rowFor(rows, 0)?.meanEvenness).toBe(80);
    expect(rowFor(rows, 0)?.meanAccuracy).toBe(95);
  });

  it('downsamples a very long history', () => {
    const many = Array.from({ length: 500 }, (_, i) =>
      attempt({ composite: 50 + (i % 40), at: `2026-08-17T19:${String(i % 60).padStart(2, '0')}:00.000Z` })
    );
    const row = rowFor(buildKeyProgress(many), 0);

    expect(row?.attempts).toBe(500);
    expect(row?.series.length).toBeLessThanOrEqual(KEY_SERIES_MAX_POINTS);
    expect(row?.smoothed).toHaveLength(row?.series.length ?? 0);
  });

  it('takes the best tier across both hands of a key', () => {
    const rows = buildKeyProgress([], [
      cell({ id: 'scaleRunner:0:right', tier: 'bronze' }),
      cell({ id: 'scaleRunner:0:left', tier: 'gold' }),
    ]);
    expect(rowFor(rows, 0)?.tier).toBe('gold');
  });

  it('reports mastery from cells even when the log is empty', () => {
    // A long-term player's attempts age out of the capped log; their stars do not.
    const rows = buildKeyProgress([], [
      cell({ id: 'scaleRunner:2:right', tier: 'silver', lastPracticedDay: '2026-05-01', bestBpm: 100 }),
    ]);
    const row = rowFor(rows, 2);

    expect(row?.attempts).toBe(0);
    expect(row?.tier).toBe('silver');
    expect(row?.lastPractisedDay).toBe('2026-05-01');
    expect(row?.bestBpm).toBe(100);
  });

  it('prefers the more recent of the log and the cell for last practised', () => {
    const rows = buildKeyProgress(
      [attempt({ day: '2026-08-17' })],
      [cell({ lastPracticedDay: '2026-05-01' })]
    );
    expect(rowFor(rows, 0)?.lastPractisedDay).toBe('2026-08-17');
  });

  it('ignores a malformed last-practised day on a cell', () => {
    const rows = buildKeyProgress([], [cell({ lastPracticedDay: '2026-02-30' })]);
    expect(rowFor(rows, 0)?.lastPractisedDay).toBeNull();
  });

  it('ignores cells belonging to another drill when filtered', () => {
    const rows = buildKeyProgress([], [cell({ id: 'chordQuest:0:right', tier: 'gold' })], {
      drillId: 'scaleRunner',
    });
    expect(rowFor(rows, 0)?.tier).toBe('none');
  });

  it('reports no best bpm for an untouched key', () => {
    expect(rowFor(buildKeyProgress([]), 0)?.bestBpm).toBeNull();
  });
});

describe('summariseKeyCoverage', () => {
  it('reports nothing touched for a new player', () => {
    const coverage = summariseKeyCoverage(buildKeyProgress([]));

    expect(coverage.touched).toBe(0);
    expect(coverage.total).toBe(12);
    expect(coverage.untouched).toHaveLength(12);
    expect(coverage.weakest).toBeNull();
    expect(coverage.strongest).toBeNull();
    expect(coverage.stalest).toBeNull();
  });

  it('counts a key touched once it has an attempt', () => {
    const coverage = summariseKeyCoverage(buildKeyProgress([attempt()]));
    expect(coverage.touched).toBe(1);
    expect(coverage.untouched).toHaveLength(11);
    expect(coverage.untouched).not.toContain('C');
  });

  it('counts a key touched from a mastered cell with no logged attempts', () => {
    const coverage = summariseKeyCoverage(
      buildKeyProgress([], [cell({ id: 'scaleRunner:7:right', tier: 'gold' })])
    );
    expect(coverage.touched).toBe(1);
    expect(coverage.untouched).not.toContain('G');
  });

  it('finds the weakest and strongest keys', () => {
    const coverage = summariseKeyCoverage(
      buildKeyProgress([
        attempt({ cellId: 'scaleRunner:0:right', composite: 95 }),
        attempt({ cellId: 'scaleRunner:7:right', composite: 60 }),
        attempt({ cellId: 'scaleRunner:5:right', composite: 80 }),
      ])
    );

    expect(coverage.strongest?.keyName).toBe('C');
    expect(coverage.weakest?.keyName).toBe('G');
  });

  it('finds the longest-neglected key', () => {
    const coverage = summariseKeyCoverage(
      buildKeyProgress([
        attempt({ cellId: 'scaleRunner:0:right', day: '2026-08-17', at: '2026-08-17T19:00:00.000Z' }),
        attempt({ cellId: 'scaleRunner:7:right', day: '2026-03-02', at: '2026-03-02T19:00:00.000Z' }),
      ])
    );
    expect(coverage.stalest?.keyName).toBe('G');
  });

  it('reports full coverage once every key is played', () => {
    const rows = buildKeyProgress(
      circleOfFifths().map((tonic) => attempt({ cellId: `scaleRunner:${tonic}:right` }))
    );
    const coverage = summariseKeyCoverage(rows);

    expect(coverage.touched).toBe(12);
    expect(coverage.untouched).toEqual([]);
  });
});

describe('keyCoverageCoaching', () => {
  it('invites a new player without implying failure', () => {
    const message = keyCoverageCoaching(summariseKeyCoverage(buildKeyProgress([])));
    expect(message).toMatch(/twelve keys/i);
    expect(message).not.toMatch(/wrong|fail|only|poor|bad/i);
  });

  it('frames an unplayed key as new ground', () => {
    const message = keyCoverageCoaching(summariseKeyCoverage(buildKeyProgress([attempt()])));
    expect(message).toMatch(/new ground/i);
  });

  it('names the key with the most room once all are played', () => {
    const rows = buildKeyProgress(
      circleOfFifths().map((tonic) =>
        attempt({ cellId: `scaleRunner:${tonic}:right`, composite: tonic === 7 ? 55 : 92 })
      )
    );
    const message = keyCoverageCoaching(summariseKeyCoverage(rows));

    expect(message).toMatch(/G major/);
    expect(message).toMatch(/room left/i);
  });

  it('never scolds, whatever the coverage', () => {
    const cases = [
      buildKeyProgress([]),
      buildKeyProgress([attempt()]),
      buildKeyProgress(
        circleOfFifths().map((tonic) => attempt({ cellId: `scaleRunner:${tonic}:right` }))
      ),
    ];

    for (const rows of cases) {
      const message = keyCoverageCoaching(summariseKeyCoverage(rows));
      expect(message).not.toMatch(/wrong|fail|lazy|neglect|bad|poor|should have/i);
    }
  });

  it('never mentions fingers, which MIDI cannot see', () => {
    const rows = buildKeyProgress([attempt()]);
    const message = keyCoverageCoaching(summariseKeyCoverage(rows));
    expect(message).not.toMatch(/finger/i);
  });
});
