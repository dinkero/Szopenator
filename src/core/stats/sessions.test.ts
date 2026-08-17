import { describe, expect, it } from 'vitest';
import {
  SESSION_GAP_MINUTES,
  buildSessions,
  summariseHistory,
  unmatchedArchiveEntries,
  type ArchiveEntry,
  type SessionAttempt,
} from './sessions';

function attempt(at: string, overrides: Partial<SessionAttempt> = {}): SessionAttempt {
  return {
    at,
    day: at.slice(0, 10),
    cellId: 'scaleRunner:0:right',
    bpm: 90,
    composite: 85,
    grade: 'B',
    evenness: 80,
    accuracy: 95,
    xp: 200,
    ...overrides,
  };
}

function archive(savedAt: string, overrides: Partial<ArchiveEntry> = {}): ArchiveEntry {
  return {
    file: `${savedAt.replace(/[:.]/g, '-')}-scaleRunner.mid`,
    drillId: 'scaleRunner',
    savedAt,
    bpm: 90,
    composite: 85,
    grade: 'B',
    ...overrides,
  };
}

describe('buildSessions', () => {
  it('returns nothing for an empty log', () => {
    expect(buildSessions([])).toEqual([]);
  });

  it('makes one session from a single attempt', () => {
    const sessions = buildSessions([attempt('2026-08-17T19:00:00.000Z')]);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.attemptCount).toBe(1);
    expect(sessions[0]?.durationMinutes).toBe(0);
    expect(sessions[0]?.day).toBe('2026-08-17');
  });

  it('groups nearby attempts into one sitting', () => {
    const sessions = buildSessions([
      attempt('2026-08-17T19:00:00.000Z'),
      attempt('2026-08-17T19:04:00.000Z'),
      attempt('2026-08-17T19:11:00.000Z'),
    ]);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.attemptCount).toBe(3);
    expect(sessions[0]?.durationMinutes).toBe(11);
  });

  it('splits two sittings on the same day', () => {
    // A morning session and an evening session are two sessions, not one day.
    const sessions = buildSessions([
      attempt('2026-08-17T08:00:00.000Z'),
      attempt('2026-08-17T20:00:00.000Z'),
    ]);

    expect(sessions).toHaveLength(2);
    expect(sessions.every((s) => s.day === '2026-08-17')).toBe(true);
  });

  it('splits exactly past the gap threshold', () => {
    const within = buildSessions([
      attempt('2026-08-17T19:00:00.000Z'),
      attempt(`2026-08-17T19:${String(SESSION_GAP_MINUTES).padStart(2, '0')}:00.000Z`),
    ]);
    expect(within).toHaveLength(1);

    const beyond = buildSessions([
      attempt('2026-08-17T19:00:00.000Z'),
      attempt(`2026-08-17T19:${String(SESSION_GAP_MINUTES + 1).padStart(2, '0')}:00.000Z`),
    ]);
    expect(beyond).toHaveLength(2);
  });

  it('honours a custom gap', () => {
    const sessions = buildSessions(
      [attempt('2026-08-17T19:00:00.000Z'), attempt('2026-08-17T19:10:00.000Z')],
      { gapMinutes: 5 }
    );
    expect(sessions).toHaveLength(2);
  });

  it('never merges across a day boundary, however small the gap', () => {
    // The day key is the player's local day and is authoritative; two attempts
    // minutes apart either side of local midnight belong to different days.
    const sessions = buildSessions([
      attempt('2026-08-17T23:58:00.000Z', { day: '2026-08-17' }),
      attempt('2026-08-18T00:02:00.000Z', { day: '2026-08-18' }),
    ]);

    expect(sessions).toHaveLength(2);
    expect(sessions.map((s) => s.day)).toEqual(['2026-08-18', '2026-08-17']);
  });

  it('returns sessions newest first', () => {
    const sessions = buildSessions([
      attempt('2026-08-15T19:00:00.000Z'),
      attempt('2026-08-17T19:00:00.000Z'),
      attempt('2026-08-16T19:00:00.000Z'),
    ]);
    expect(sessions.map((s) => s.day)).toEqual(['2026-08-17', '2026-08-16', '2026-08-15']);
  });

  it('sorts attempts within a session oldest first', () => {
    const sessions = buildSessions([
      attempt('2026-08-17T19:10:00.000Z', { composite: 90 }),
      attempt('2026-08-17T19:00:00.000Z', { composite: 70 }),
    ]);
    expect(sessions[0]?.attempts.map((a) => a.composite)).toEqual([70, 90]);
  });

  it('handles attempts arriving in a jumbled order', () => {
    const sessions = buildSessions([
      attempt('2026-08-17T20:30:00.000Z'),
      attempt('2026-08-17T08:00:00.000Z'),
      attempt('2026-08-17T08:05:00.000Z'),
      attempt('2026-08-17T20:35:00.000Z'),
    ]);
    expect(sessions).toHaveLength(2);
    expect(sessions.map((s) => s.attemptCount)).toEqual([2, 2]);
  });

  it('summarises a session', () => {
    const sessions = buildSessions([
      attempt('2026-08-17T19:00:00.000Z', { composite: 70, grade: 'C', xp: 100, bpm: 80 }),
      attempt('2026-08-17T19:05:00.000Z', {
        composite: 96,
        grade: 'A',
        xp: 300,
        bpm: 110,
        cellId: 'scaleRunner:7:right',
      }),
    ]);
    const session = sessions[0];

    expect(session?.meanComposite).toBe(83);
    expect(session?.bestComposite).toBe(96);
    expect(session?.bestGrade).toBe('A');
    expect(session?.totalXp).toBe(400);
    expect(session?.cellCount).toBe(2);
    expect(session?.topBpm).toBe(110);
  });

  it('picks the best grade, not the last', () => {
    const sessions = buildSessions([
      attempt('2026-08-17T19:00:00.000Z', { grade: 'S' }),
      attempt('2026-08-17T19:05:00.000Z', { grade: 'D' }),
    ]);
    expect(sessions[0]?.bestGrade).toBe('S');
  });

  it('drops attempts with an unusable day rather than guessing one', () => {
    const sessions = buildSessions([
      attempt('2026-08-17T19:00:00.000Z', { day: '2026-02-30' }),
      attempt('2026-08-17T19:05:00.000Z', { day: 'sometime' }),
      attempt('2026-08-17T19:10:00.000Z'),
    ]);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.attemptCount).toBe(1);
  });

  it('drops attempts with an unparseable timestamp', () => {
    const sessions = buildSessions([
      attempt('2026-08-17T19:00:00.000Z'),
      attempt('not a timestamp', { day: '2026-08-17' }),
    ]);
    expect(sessions[0]?.attemptCount).toBe(1);
  });

  it('labels the day without a redundant current year', () => {
    const sessions = buildSessions([attempt('2026-08-17T19:00:00.000Z')], {
      today: '2026-08-17',
    });
    expect(sessions[0]?.dayLabel).toBe('17 Aug');
  });

  it('labels an older year explicitly', () => {
    const sessions = buildSessions([attempt('2025-12-31T19:00:00.000Z')], {
      today: '2026-08-17',
    });
    expect(sessions[0]?.dayLabel).toBe('31 Dec 2025');
  });

  it('caps the list when asked', () => {
    const attempts = Array.from({ length: 10 }, (_, i) =>
      attempt(`2026-08-${String(i + 1).padStart(2, '0')}T19:00:00.000Z`)
    );
    expect(buildSessions(attempts, { limit: 3 })).toHaveLength(3);
    expect(buildSessions(attempts, { limit: 0 })).toHaveLength(0);
  });

  it('gives every session a distinct id', () => {
    const sessions = buildSessions([
      attempt('2026-08-17T08:00:00.000Z'),
      attempt('2026-08-17T20:00:00.000Z'),
      attempt('2026-08-16T20:00:00.000Z'),
    ]);
    expect(new Set(sessions.map((s) => s.id)).size).toBe(3);
  });

  it('handles a gap of months between sessions', () => {
    const sessions = buildSessions([
      attempt('2026-01-05T19:00:00.000Z'),
      attempt('2026-08-17T19:00:00.000Z'),
    ]);
    expect(sessions).toHaveLength(2);
    expect(sessions.map((s) => s.day)).toEqual(['2026-08-17', '2026-01-05']);
  });

  it('handles a day with many attempts', () => {
    const attempts = Array.from({ length: 24 }, (_, i) =>
      attempt(`2026-08-17T19:${String(i).padStart(2, '0')}:00.000Z`)
    );
    const sessions = buildSessions(attempts);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.attemptCount).toBe(24);
  });
});

describe('archive pairing', () => {
  it('pairs an attempt with a recording saved at the same moment', () => {
    const sessions = buildSessions([attempt('2026-08-17T19:00:00.000Z')], {
      archive: [archive('2026-08-17T19:00:02.000Z')],
    });
    expect(sessions[0]?.attempts[0]?.archiveFile).toBe(
      '2026-08-17T19-00-02-000Z-scaleRunner.mid'
    );
  });

  it('leaves the file null with no archive at all', () => {
    // The preload bridge is absent under plain vite and in tests.
    const sessions = buildSessions([attempt('2026-08-17T19:00:00.000Z')]);
    expect(sessions[0]?.attempts[0]?.archiveFile).toBeNull();
  });

  it('leaves the file null when nothing is close enough in time', () => {
    const sessions = buildSessions([attempt('2026-08-17T19:00:00.000Z')], {
      archive: [archive('2026-08-17T21:00:00.000Z')],
    });
    expect(sessions[0]?.attempts[0]?.archiveFile).toBeNull();
  });

  it('never gives two attempts the same file', () => {
    const sessions = buildSessions(
      [
        attempt('2026-08-17T19:00:00.000Z', { composite: 70 }),
        attempt('2026-08-17T19:00:30.000Z', { composite: 90 }),
      ],
      {
        archive: [
          archive('2026-08-17T19:00:05.000Z', { composite: 70 }),
          archive('2026-08-17T19:00:35.000Z', { composite: 90 }),
        ],
      }
    );

    const files = sessions[0]?.attempts.map((a) => a.archiveFile) ?? [];
    expect(files.every((file) => file !== null)).toBe(true);
    expect(new Set(files).size).toBe(2);
  });

  it('prefers the recording whose score agrees', () => {
    const sessions = buildSessions([attempt('2026-08-17T19:00:20.000Z', { composite: 91.5 })], {
      archive: [
        archive('2026-08-17T19:00:19.000Z', { composite: 44 }),
        archive('2026-08-17T19:00:40.000Z', { composite: 91.5, file: 'right.mid' }),
      ],
    });
    expect(sessions[0]?.attempts[0]?.archiveFile).toBe('right.mid');
  });

  it('ignores an archive entry with an unparseable timestamp', () => {
    const sessions = buildSessions([attempt('2026-08-17T19:00:00.000Z')], {
      archive: [archive('whenever')],
    });
    expect(sessions[0]?.attempts[0]?.archiveFile).toBeNull();
  });
});

describe('unmatchedArchiveEntries', () => {
  it('reports every recording when the log is empty', () => {
    // Attempts that aged out of the capped log leave their files behind.
    const entries = unmatchedArchiveEntries([], [archive('2026-08-17T19:00:00.000Z')]);
    expect(entries).toHaveLength(1);
  });

  it('reports nothing when every recording is claimed', () => {
    const entries = unmatchedArchiveEntries(
      [attempt('2026-08-17T19:00:00.000Z')],
      [archive('2026-08-17T19:00:01.000Z')]
    );
    expect(entries).toEqual([]);
  });

  it('reports only the leftovers', () => {
    const entries = unmatchedArchiveEntries(
      [attempt('2026-08-17T19:00:00.000Z')],
      [
        archive('2026-08-17T19:00:01.000Z'),
        archive('2025-05-05T10:00:00.000Z', { file: 'old.mid' }),
      ]
    );
    expect(entries.map((e) => e.file)).toEqual(['old.mid']);
  });

  it('handles an empty archive', () => {
    expect(unmatchedArchiveEntries([attempt('2026-08-17T19:00:00.000Z')], [])).toEqual([]);
  });
});

describe('summariseHistory', () => {
  it('reports nulls rather than zeros for no history', () => {
    const summary = summariseHistory([]);

    expect(summary.sessionCount).toBe(0);
    expect(summary.attemptCount).toBe(0);
    expect(summary.meanComposite).toBeNull();
    expect(summary.bestComposite).toBeNull();
    expect(summary.meanAttemptsPerSession).toBeNull();
    expect(summary.lastSessionDay).toBeNull();
  });

  it('totals across sessions', () => {
    const sessions = buildSessions([
      attempt('2026-08-16T19:00:00.000Z', { composite: 70, xp: 100 }),
      attempt('2026-08-17T19:00:00.000Z', { composite: 90, xp: 300 }),
      attempt('2026-08-17T19:05:00.000Z', { composite: 80, xp: 200 }),
    ]);
    const summary = summariseHistory(sessions);

    expect(summary.sessionCount).toBe(2);
    expect(summary.attemptCount).toBe(3);
    expect(summary.totalXp).toBe(600);
    expect(summary.meanComposite).toBeCloseTo(80, 10);
    expect(summary.bestComposite).toBe(90);
    expect(summary.meanAttemptsPerSession).toBeCloseTo(1.5, 10);
  });

  it('reports the most recent session day', () => {
    const summary = summariseHistory(
      buildSessions([
        attempt('2026-08-10T19:00:00.000Z'),
        attempt('2026-08-17T19:00:00.000Z'),
      ])
    );
    expect(summary.lastSessionDay).toBe('2026-08-17');
  });
});
