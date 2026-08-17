import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SESSION_LIMIT,
  OVERALL_SERIES_MAX_POINTS,
  buildStatsOverview,
  overviewHeadline,
} from './overview';
import {
  createProfile,
  withAttemptLogEntry,
  withPracticeDay,
  type AttemptLogEntry,
  type Profile,
} from '../profile/profile';
import type { ArchiveEntry } from './sessions';

const NOW = '2026-08-17T19:00:00.000Z';
const TODAY = '2026-08-17';

function entry(overrides: Partial<AttemptLogEntry> = {}): AttemptLogEntry {
  return {
    at: NOW,
    day: TODAY,
    cellId: 'scaleRunner:0:right',
    bpm: 90,
    composite: 85,
    grade: 'B',
    evenness: 80,
    accuracy: 95,
    xp: 210,
    ...overrides,
  };
}

/**
 * A profile with `count` attempts, one per day, on consecutive days ending
 * today — the shape a practice run actually has.
 */
function profileWithHistory(count: number, composites?: readonly number[]): Profile {
  let profile = createProfile(NOW);
  const firstDayOfMonth = 17 - (count - 1);

  for (let i = 0; i < count; i += 1) {
    const day = `2026-08-${String(firstDayOfMonth + i).padStart(2, '0')}`;
    profile = withPracticeDay(profile, day);
    profile = withAttemptLogEntry(
      profile,
      entry({
        day,
        at: `${day}T19:00:00.000Z`,
        composite: composites?.[i] ?? 85,
      })
    );
  }

  return { ...profile, totalAttempts: count };
}

describe('buildStatsOverview', () => {
  it('reports a brand-new profile as empty without throwing', () => {
    const overview = buildStatsOverview(createProfile(NOW), TODAY);

    expect(overview.empty).toBe(true);
    expect(overview.totalAttempts).toBe(0);
    expect(overview.sessions).toEqual([]);
    expect(overview.overallSeries).toEqual([]);
    expect(overview.practiceDayCount).toBe(0);
    expect(overview.currentPracticeRun).toBe(0);
    expect(overview.longestPracticeRun).toBe(0);
  });

  it('still renders a heatmap grid and all 12 keys when empty', () => {
    // The empty grid is the invitation, so it must exist.
    const overview = buildStatsOverview(createProfile(NOW), TODAY);

    expect(overview.heatmap.weeks.length).toBeGreaterThan(0);
    expect(overview.keys).toHaveLength(12);
    expect(overview.keyCoverage.touched).toBe(0);
  });

  it('handles a single day of practice', () => {
    const overview = buildStatsOverview(profileWithHistory(1), TODAY);

    expect(overview.empty).toBe(false);
    expect(overview.sessions).toHaveLength(1);
    expect(overview.overallSeries).toHaveLength(1);
    expect(overview.practiceDayCount).toBe(1);
  });

  it('is not empty for a migrated v1 profile with days but no logged attempts', () => {
    // A v1 profile keeps its practice days and loses only per-attempt history.
    const migrated: Profile = {
      ...withPracticeDay(createProfile(NOW), '2026-08-10'),
      totalAttempts: 137,
    };
    const overview = buildStatsOverview(migrated, TODAY);

    expect(overview.empty).toBe(false);
    expect(overview.totalAttempts).toBe(137);
    expect(overview.heatmap.practisedDayCount).toBe(1);
    // No log, so no per-attempt series to plot.
    expect(overview.overallSeries).toEqual([]);
    expect(overview.sessions).toEqual([]);
  });

  it('takes the lifetime attempt count from the profile, not the capped log', () => {
    const profile: Profile = { ...profileWithHistory(3), totalAttempts: 900 };
    expect(buildStatsOverview(profile, TODAY).totalAttempts).toBe(900);
  });

  it('orders the overall series chronologically regardless of log order', () => {
    let profile = createProfile(NOW);
    profile = withAttemptLogEntry(
      profile,
      entry({ at: '2026-08-17T20:00:00.000Z', composite: 90 })
    );
    profile = withAttemptLogEntry(
      profile,
      entry({ at: '2026-08-17T18:00:00.000Z', composite: 70 })
    );

    expect(buildStatsOverview(profile, TODAY).overallSeries).toEqual([70, 90]);
  });

  it('downsamples a very long history', () => {
    let profile = createProfile(NOW);
    for (let i = 0; i < 400; i += 1) {
      profile = withAttemptLogEntry(
        profile,
        entry({ at: `2026-08-17T${String(i % 24).padStart(2, '0')}:00:00.000Z`, composite: 50 + (i % 30) })
      );
    }
    const overview = buildStatsOverview(profile, TODAY);

    expect(overview.overallSeries.length).toBeLessThanOrEqual(OVERALL_SERIES_MAX_POINTS);
    expect(overview.overallSmoothed).toHaveLength(overview.overallSeries.length);
  });

  it('detects an improving overall trend', () => {
    const overview = buildStatsOverview(profileWithHistory(8, [55, 58, 62, 66, 84, 88, 91, 94]), TODAY);
    expect(overview.overallTrend.trend).toBe('up');
    expect(overview.overallTrend.confident).toBe(true);
  });

  it('claims no trend from a single attempt', () => {
    const overview = buildStatsOverview(profileWithHistory(1), TODAY);
    expect(overview.overallTrend.confident).toBe(false);
    expect(overview.overallTrend.trend).toBe('flat');
  });

  it('counts practice runs from the day list', () => {
    const overview = buildStatsOverview(profileWithHistory(17), TODAY);
    expect(overview.practiceDayCount).toBe(17);
    expect(overview.longestPracticeRun).toBe(17);
    expect(overview.currentPracticeRun).toBe(17);
  });

  it('handles gaps of months in the practice history', () => {
    let profile = withPracticeDay(createProfile(NOW), '2025-11-05');
    profile = withPracticeDay(profile, TODAY);
    profile = withAttemptLogEntry(profile, entry({ day: '2025-11-05', at: '2025-11-05T19:00:00.000Z' }));
    profile = withAttemptLogEntry(profile, entry());

    const overview = buildStatsOverview(profile, TODAY);

    expect(overview.practiceDayCount).toBe(2);
    expect(overview.longestPracticeRun).toBe(1);
    expect(overview.sessions).toHaveLength(2);
  });

  it('honours a custom heatmap window', () => {
    const overview = buildStatsOverview(createProfile(NOW), TODAY, { heatmapDays: 14 });
    expect(overview.heatmapSummary.windowDays).toBe(14);
  });

  it('caps the session list by default', () => {
    let profile = createProfile(NOW);
    for (let i = 0; i < DEFAULT_SESSION_LIMIT + 12; i += 1) {
      const day = `2026-0${i < 28 ? '7' : '8'}-${String((i % 28) + 1).padStart(2, '0')}`;
      profile = withAttemptLogEntry(profile, entry({ day, at: `${day}T19:00:00.000Z` }));
    }
    expect(buildStatsOverview(profile, TODAY).sessions.length).toBeLessThanOrEqual(
      DEFAULT_SESSION_LIMIT
    );
  });

  it('honours a custom session limit', () => {
    const overview = buildStatsOverview(profileWithHistory(10), TODAY, { sessionLimit: 4 });
    expect(overview.sessions).toHaveLength(4);
  });

  it('pairs sessions with the archive when one is supplied', () => {
    const archive: ArchiveEntry[] = [
      {
        file: '2026-08-17-scaleRunner.mid',
        drillId: 'scaleRunner',
        savedAt: `${TODAY}T19:00:05.000Z`,
        bpm: 90,
        composite: 85,
        grade: 'B',
      },
    ];
    const overview = buildStatsOverview(profileWithHistory(1), TODAY, { archive });

    expect(overview.sessions[0]?.attempts[0]?.archiveFile).toBe('2026-08-17-scaleRunner.mid');
    expect(overview.orphanedRecordings).toEqual([]);
  });

  it('degrades without an archive rather than failing', () => {
    // The preload bridge is absent under plain vite and in tests.
    const overview = buildStatsOverview(profileWithHistory(2), TODAY);

    expect(overview.orphanedRecordings).toEqual([]);
    expect(overview.sessions.every((s) => s.attempts.every((a) => a.archiveFile === null))).toBe(
      true
    );
  });

  it('lists recordings that no logged attempt explains', () => {
    const archive: ArchiveEntry[] = [
      {
        file: 'ancient.mid',
        drillId: 'scaleRunner',
        savedAt: '2024-01-01T10:00:00.000Z',
        bpm: 60,
        composite: 40,
        grade: 'D',
      },
    ];
    const overview = buildStatsOverview(profileWithHistory(1), TODAY, { archive });
    expect(overview.orphanedRecordings.map((e) => e.file)).toEqual(['ancient.mid']);
  });

  it('can filter the per-key charts to one hand', () => {
    let profile = createProfile(NOW);
    profile = withAttemptLogEntry(profile, entry({ cellId: 'scaleRunner:0:right', composite: 80 }));
    profile = withAttemptLogEntry(
      profile,
      entry({ cellId: 'scaleRunner:0:left', composite: 60, at: '2026-08-17T19:10:00.000Z' })
    );

    const both = buildStatsOverview(profile, TODAY);
    const left = buildStatsOverview(profile, TODAY, { hand: 'left' });

    expect(both.keys.find((k) => k.tonic === 0)?.attempts).toBe(2);
    expect(left.keys.find((k) => k.tonic === 0)?.attempts).toBe(1);
    expect(left.keys.find((k) => k.tonic === 0)?.meanComposite).toBe(60);
  });

  it('carries level and mastery through for the header', () => {
    const profile: Profile = { ...profileWithHistory(3), totalXp: 5000 };
    const overview = buildStatsOverview(profile, TODAY);

    expect(overview.level.level).toBeGreaterThan(1);
    expect(overview.mastery.total).toBe(0);
  });

  it('survives an invalid today rather than throwing', () => {
    const overview = buildStatsOverview(profileWithHistory(3), '2026-02-30');

    expect(overview.heatmap.weeks).toEqual([]);
    expect(overview.currentPracticeRun).toBe(0);
    // The rest of the screen still has its data.
    expect(overview.sessions.length).toBeGreaterThan(0);
    expect(overview.keys).toHaveLength(12);
  });

  it('survives a profile carrying malformed days and cell ids', () => {
    let profile = createProfile(NOW);
    profile = withAttemptLogEntry(profile, entry({ day: '2026-02-30' }));
    profile = withAttemptLogEntry(profile, entry({ cellId: 'nonsense' }));
    profile = withAttemptLogEntry(profile, entry());
    profile = { ...profile, practiceDays: ['2026-02-30', 'whenever', TODAY] };

    const overview = buildStatsOverview(profile, TODAY);

    expect(overview.practiceDayCount).toBe(1);
    expect(overview.keys.reduce((total, key) => total + key.attempts, 0)).toBe(2);
    expect(overview.sessions.length).toBeGreaterThan(0);
  });

  it('handles a day with many attempts as one session', () => {
    let profile = createProfile(NOW);
    for (let i = 0; i < 12; i += 1) {
      profile = withAttemptLogEntry(
        profile,
        entry({ at: `2026-08-17T19:${String(i * 3).padStart(2, '0')}:00.000Z` })
      );
    }
    const overview = buildStatsOverview(profile, TODAY);

    expect(overview.sessions).toHaveLength(1);
    expect(overview.sessions[0]?.attemptCount).toBe(12);
    expect(overview.heatmap.busiestDayAttempts).toBe(12);
  });
});

describe('overviewHeadline', () => {
  it('invites a new player', () => {
    const message = overviewHeadline(buildStatsOverview(createProfile(NOW), TODAY));
    expect(message).toMatch(/play one drill/i);
  });

  it('names a practice run', () => {
    const message = overviewHeadline(buildStatsOverview(profileWithHistory(5), TODAY));
    expect(message).toMatch(/days running/i);
  });

  it('coaches a decline without shaming it', () => {
    // Three days ago onwards, so there is no current run to report instead.
    let profile = createProfile(NOW);
    const composites = [95, 94, 92, 70, 66, 62];
    composites.forEach((composite, i) => {
      const day = `2026-07-${String(i + 1).padStart(2, '0')}`;
      profile = withPracticeDay(profile, day);
      profile = withAttemptLogEntry(
        profile,
        entry({ day, at: `${day}T19:00:00.000Z`, composite })
      );
    });
    profile = { ...profile, totalAttempts: composites.length };

    const message = overviewHeadline(buildStatsOverview(profile, TODAY));

    expect(message).toMatch(/back off a rung/i);
    expect(message).not.toMatch(/wrong|fail|bad|poor/i);
  });

  it('never scolds and never mentions notation or fingers', () => {
    const cases = [
      createProfile(NOW),
      profileWithHistory(1),
      profileWithHistory(5),
      profileWithHistory(8, [95, 94, 92, 70, 66, 62, 60, 58]),
      profileWithHistory(8, [55, 58, 62, 66, 84, 88, 91, 94]),
    ];

    for (const profile of cases) {
      const message = overviewHeadline(buildStatsOverview(profile, TODAY));
      expect(message).not.toMatch(/wrong|lazy|should have|pathetic|poor/i);
      expect(message).not.toMatch(/stave|staff|clef|finger/i);
      expect(message.length).toBeGreaterThan(0);
    }
  });
});
