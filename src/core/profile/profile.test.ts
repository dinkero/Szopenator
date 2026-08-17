import { describe, expect, it } from 'vitest';
import {
  ATTEMPT_LOG_LIMIT,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  coerceProfile,
  createProfile,
  exportProfile,
  importProfile,
  isPersonalBest,
  migrateProfile,
  personalBestArchiveFile,
  withAttemptLogEntry,
  withPracticeDay,
  withRecord,
  withUnlockedNodes,
  type AttemptLogEntry,
  type DrillRecord,
} from './profile';

const NOW = '2026-01-15T10:00:00.000Z';

describe('createProfile', () => {
  it('stamps the current schema version', () => {
    expect(createProfile(NOW).schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('starts empty with no streak and no XP', () => {
    const profile = createProfile(NOW);
    expect(profile.totalXp).toBe(0);
    expect(profile.streak.current).toBe(0);
    expect(profile.cells).toEqual({});
    expect(profile.records).toEqual({});
  });

  it('defaults to hybrid sound mode', () => {
    // The piano voices the player's notes at zero latency. This must not
    // silently default to the app-voiced path.
    expect(createProfile(NOW).settings.soundMode).toBe('hybrid');
  });

  it('carries a latency offset field from day one', () => {
    // The calibration wizard is Phase 2, but the field must already persist or
    // adding it later invalidates every stored personal best.
    expect(createProfile(NOW).settings.inputLatencyOffsetMs).toBe(0);
  });
});

describe('migrateProfile', () => {
  it('creates a fresh profile when nothing is stored', () => {
    const result = migrateProfile(null, NOW);
    expect(result.reset).toBe('missing');
    expect(result.profile.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('leaves a current-version profile alone', () => {
    const original = createProfile(NOW);
    const result = migrateProfile(JSON.parse(JSON.stringify(original)), NOW);
    expect(result.applied).toEqual([]);
    expect(result.reset).toBeNull();
    expect(result.profile.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('migrates an unversioned profile from version 0', () => {
    // Profiles written before versioning existed must still load.
    const legacy = { totalXp: 500, streak: { current: 3, longest: 5, lastCompletedDay: null } };
    const result = migrateProfile(legacy, NOW);

    // Every version in the chain runs, in order.
    expect(result.applied).toEqual([0, 1, 2, 3]);
    expect(result.reset).toBeNull();
    expect(result.profile.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(result.profile.totalXp).toBe(500);
  });

  it('preserves earned progress through a migration', () => {
    const legacy = {
      totalXp: 12_345,
      streak: { current: 21, longest: 30, lastCompletedDay: '2026-01-14' },
      practiceDays: ['2026-01-13', '2026-01-14'],
    };
    const result = migrateProfile(legacy, NOW);

    expect(result.profile.totalXp).toBe(12_345);
    expect(result.profile.streak.current).toBe(21);
    expect(result.profile.streak.lastCompletedDay).toBe('2026-01-14');
    expect(result.profile.practiceDays).toEqual(['2026-01-13', '2026-01-14']);
  });

  it('upgrades a v1 profile to the current version without losing anything earned', () => {
    // The one migration that matters in practice: a real player's v1 profile.
    const v1 = {
      schemaVersion: 1,
      createdAt: '2025-11-01T09:00:00.000Z',
      totalXp: 48_200,
      totalAttempts: 137,
      streak: { current: 21, longest: 34, lastCompletedDay: '2026-01-14' },
      cells: {
        'scaleRunner:0:right': {
          tier: 'silver',
          meanComposite: 91.5,
          attempts: 40,
          lastPracticedDay: '2026-01-14',
          bestBpm: 110,
        },
      },
      records: {
        'scaleRunner:0:right': {
          bpm: 110,
          composite: 95.5,
          grade: 'A',
          evenness: 89,
          accuracy: 100,
          maxCombo: 44,
          achievedAt: '2026-01-10T20:00:00.000Z',
        },
      },
      settings: { inputLatencyOffsetMs: 18, soundMode: 'appVoiced', countOffBeats: 2 },
      practiceDays: ['2026-01-12', '2026-01-13', '2026-01-14'],
    };

    const result = migrateProfile(v1, NOW);

    expect(result.applied).toEqual([1, 2, 3]);
    expect(result.reset).toBeNull();
    expect(result.profile.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);

    expect(result.profile.totalXp).toBe(48_200);
    expect(result.profile.totalAttempts).toBe(137);
    expect(result.profile.streak).toEqual({
      current: 21,
      longest: 34,
      lastCompletedDay: '2026-01-14',
    });
    expect(result.profile.cells['scaleRunner:0:right']?.tier).toBe('silver');
    expect(result.profile.cells['scaleRunner:0:right']?.bestBpm).toBe(110);
    expect(result.profile.records['scaleRunner:0:right']?.composite).toBe(95.5);
    expect(result.profile.practiceDays).toEqual(['2026-01-12', '2026-01-13', '2026-01-14']);
    expect(result.profile.settings.inputLatencyOffsetMs).toBe(18);
    expect(result.profile.settings.soundMode).toBe('appVoiced');
    expect(result.profile.settings.countOffBeats).toBe(2);
    expect(result.profile.createdAt).toBe('2025-11-01T09:00:00.000Z');
  });

  it('starts the attempt log empty rather than inventing history', () => {
    // A v1 profile never stored per-attempt history. Fabricating entries from
    // personal bests would put points on the charts for attempts that never
    // happened.
    const v1 = {
      schemaVersion: 1,
      totalAttempts: 137,
      records: { 'scaleRunner:0:right': { bpm: 110, composite: 95.5, grade: 'A' } },
      practiceDays: ['2026-01-14'],
    };
    const result = migrateProfile(v1, NOW);

    expect(result.profile.attemptLog).toEqual([]);
    // The heatmap still has its history, which is what the player would notice.
    expect(result.profile.practiceDays).toEqual(['2026-01-14']);
  });

  it('preserves an attempt log that is already present', () => {
    const v1 = {
      schemaVersion: 1,
      attemptLog: [
        { at: '2026-01-14T20:00:00.000Z', day: '2026-01-14', cellId: 'a', composite: 80 },
      ],
    };
    expect(migrateProfile(v1, NOW).profile.attemptLog).toHaveLength(1);
  });

  it('refuses a profile from a newer build rather than coercing it', () => {
    // Coercing would silently discard fields the newer build depends on.
    const future = { schemaVersion: CURRENT_SCHEMA_VERSION + 1, totalXp: 999 };
    const result = migrateProfile(future, NOW);

    expect(result.reset).toBe('futureVersion');
    expect(result.profile.totalXp).toBe(0);
  });

  it('degrades to a fresh profile for non-object data', () => {
    expect(migrateProfile('nonsense', NOW).reset).toBe('corrupt');
    expect(migrateProfile(42, NOW).reset).toBe('corrupt');
    expect(migrateProfile([], NOW).reset).toBe('corrupt');
  });

  it('never throws on hostile input', () => {
    // An app that cannot open has lost everything regardless of the file.
    const hostile = [null, undefined, '', '{]', 0, true, [], {}, { schemaVersion: 'x' }];
    for (const input of hostile) {
      expect(() => migrateProfile(input, NOW)).not.toThrow();
    }
  });
});

describe('migrateProfile — version 1 to 2 (archivedFile on records)', () => {
  /**
   * A realistic v1 profile: a player 21 days into a streak with several mastery
   * cells and personal bests. Nothing here may be lost.
   */
  const v1Profile = {
    schemaVersion: 1,
    createdAt: '2025-12-01T09:00:00.000Z',
    updatedAt: '2026-01-14T21:30:00.000Z',
    totalXp: 18_400,
    streak: { current: 21, longest: 24, lastCompletedDay: '2026-01-14' },
    cells: {
      'scaleRunner:0:right': {
        id: 'scaleRunner:0:right',
        tier: 'silver',
        meanComposite: 91.2,
        attempts: 37,
        lastPracticedDay: '2026-01-14',
        bestBpm: 110,
      },
      'scaleRunner:7:left': {
        id: 'scaleRunner:7:left',
        tier: 'bronze',
        meanComposite: 78.4,
        attempts: 9,
        lastPracticedDay: '2026-01-10',
        bestBpm: 80,
      },
    },
    records: {
      'scaleRunner:0:right': {
        cellId: 'scaleRunner:0:right',
        bpm: 110,
        composite: 95.5,
        grade: 'A',
        evenness: 89,
        accuracy: 100,
        maxCombo: 30,
        achievedAt: '2026-01-14T21:25:00.000Z',
      },
      'scaleRunner:7:left': {
        cellId: 'scaleRunner:7:left',
        bpm: 80,
        composite: 81.2,
        grade: 'C',
        evenness: 70,
        accuracy: 93,
        maxCombo: 12,
        achievedAt: '2026-01-10T20:00:00.000Z',
      },
    },
    settings: {
      inputLatencyOffsetMs: 12,
      soundMode: 'appVoiced',
      metronomeEnabled: false,
      adaptiveMusicEnabled: true,
      sfxEnabled: true,
      masterVolume: 0.65,
      preferredMidiDeviceId: 'p145-usb',
      countOffBeats: 2,
    },
    totalAttempts: 214,
    practiceDays: ['2026-01-12', '2026-01-13', '2026-01-14'],
  };

  it('applies the 1 to 2 migration on its way to the current version', () => {
    const result = migrateProfile(v1Profile, NOW);
    expect(result.applied).toContain(1);
    expect(result.reset).toBeNull();
    expect(result.profile.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('keeps the streak intact', () => {
    // A bug here would destroy the single thing the player would miss most.
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.streak).toEqual({
      current: 21,
      longest: 24,
      lastCompletedDay: '2026-01-14',
    });
  });

  it('keeps XP, attempt count and practice days intact', () => {
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.totalXp).toBe(18_400);
    expect(profile.totalAttempts).toBe(214);
    expect(profile.practiceDays).toEqual(['2026-01-12', '2026-01-13', '2026-01-14']);
  });

  it('keeps every mastery cell and its tier', () => {
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(Object.keys(profile.cells)).toEqual(['scaleRunner:0:right', 'scaleRunner:7:left']);
    expect(profile.cells['scaleRunner:0:right']).toEqual({
      id: 'scaleRunner:0:right',
      tier: 'silver',
      meanComposite: 91.2,
      attempts: 37,
      lastPracticedDay: '2026-01-14',
      bestBpm: 110,
    });
  });

  it('keeps every setting, including the latency offset', () => {
    // Re-deriving the latency offset would invalidate every stored best.
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.settings.inputLatencyOffsetMs).toBe(12);
    expect(profile.settings.soundMode).toBe('appVoiced');
    expect(profile.settings.countOffBeats).toBe(2);
    expect(profile.settings.preferredMidiDeviceId).toBe('p145-usb');
    expect(profile.settings.masterVolume).toBe(0.65);
    expect(profile.settings.metronomeEnabled).toBe(false);
  });

  it('keeps every personal best score untouched', () => {
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.records['scaleRunner:0:right']).toMatchObject({
      bpm: 110,
      composite: 95.5,
      grade: 'A',
      evenness: 89,
      accuracy: 100,
      maxCombo: 30,
      achievedAt: '2026-01-14T21:25:00.000Z',
    });
    expect(profile.records['scaleRunner:7:left']?.composite).toBe(81.2);
  });

  it('adds archivedFile as null to every pre-existing record', () => {
    // A v1 profile genuinely does not know which archived file its best was, and
    // guessing would replay someone else's key.
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.records['scaleRunner:0:right']?.archivedFile).toBeNull();
    expect(profile.records['scaleRunner:7:left']?.archivedFile).toBeNull();
  });

  it('reports no ghost available for a migrated record', () => {
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(personalBestArchiveFile(profile, 'scaleRunner:0:right')).toBeNull();
  });

  it('handles a v1 profile with no records at all', () => {
    const result = migrateProfile({ schemaVersion: 1, totalXp: 10 }, NOW);
    expect(result.reset).toBeNull();
    expect(result.profile.records).toEqual({});
  });

  it('handles a v1 profile whose records field is the wrong type', () => {
    const result = migrateProfile({ schemaVersion: 1, records: 'gone' }, NOW);
    expect(result.reset).toBeNull();
    expect(result.profile.records).toEqual({});
  });

  it('survives a record entry that is not an object', () => {
    const result = migrateProfile({ schemaVersion: 1, records: { a: 42, b: null } }, NOW);
    expect(result.reset).toBeNull();
    // Coercion repairs them into valid records rather than dropping the profile.
    expect(result.profile.records.a?.composite).toBe(0);
    expect(result.profile.records.a?.archivedFile).toBeNull();
  });

  it('walks the whole chain from version 0 through to current', () => {
    const legacy = {
      totalXp: 900,
      records: { 'scaleRunner:0:right': { composite: 70, grade: 'C' } },
    };
    const result = migrateProfile(legacy, NOW);

    expect(result.applied).toEqual([0, 1, 2, 3]);
    expect(result.profile.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(result.profile.totalXp).toBe(900);
    expect(result.profile.records['scaleRunner:0:right']?.archivedFile).toBeNull();
  });

  it('has a migration registered for every version below the current one', () => {
    // A gap in the chain resets the player's profile, so it is worth asserting
    // rather than discovering.
    for (let version = 0; version < CURRENT_SCHEMA_VERSION; version += 1) {
      const result = migrateProfile({ schemaVersion: version, totalXp: 5 }, NOW);
      expect(result.reset, `version ${version}`).toBeNull();
      expect(result.profile.totalXp, `version ${version}`).toBe(5);
    }
  });

  it('still refuses a profile from a build newer than the current version', () => {
    expect(
      migrateProfile({ schemaVersion: CURRENT_SCHEMA_VERSION + 1, totalXp: 999 }, NOW).reset
    ).toBe('futureVersion');
  });
});

describe('migrateProfile — version 2 to 3 (skill-tree unlocks)', () => {
  /**
   * A realistic version 2 profile: a player deep into a streak with real XP, a
   * partly-filled mastery grid, personal bests carrying archived filenames, and
   * tuned settings. Adding skill-tree unlocks may not cost them any of it.
   */
  const v2Profile = {
    schemaVersion: 2,
    createdAt: '2025-12-01T09:00:00.000Z',
    updatedAt: '2026-01-14T21:30:00.000Z',
    totalXp: 18_420,
    streak: { current: 21, longest: 34, lastCompletedDay: '2026-01-14' },
    cells: {
      'scaleRunner:0:right': {
        id: 'scaleRunner:0:right',
        tier: 'gold',
        meanComposite: 96.5,
        attempts: 27,
        lastPracticedDay: '2026-01-14',
        bestBpm: 120,
      },
      'scaleRunner:7:left': {
        id: 'scaleRunner:7:left',
        tier: 'bronze',
        meanComposite: 81.25,
        attempts: 6,
        lastPracticedDay: '2026-01-12',
        bestBpm: 80,
      },
    },
    records: {
      'scaleRunner:0:right': {
        cellId: 'scaleRunner:0:right',
        bpm: 120,
        composite: 98.2,
        grade: 'S',
        evenness: 91,
        accuracy: 100,
        maxCombo: 30,
        achievedAt: '2026-01-10T18:00:00.000Z',
        archivedFile: '2026-01-10-scaleRunner.mid',
      },
    },
    settings: {
      inputLatencyOffsetMs: 14,
      soundMode: 'appVoiced',
      metronomeEnabled: true,
      adaptiveMusicEnabled: false,
      sfxEnabled: true,
      masterVolume: 0.75,
      preferredMidiDeviceId: 'p145-usb',
      countOffBeats: 4,
    },
    totalAttempts: 133,
    practiceDays: ['2026-01-12', '2026-01-13', '2026-01-14'],
  };

  it('applies the 2 to 3 migration on its way to the current version', () => {
    const result = migrateProfile(v2Profile, NOW);
    expect(result.applied).toEqual([2, 3]);
    expect(result.reset).toBeNull();
    expect(result.profile.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('introduces an empty unlock list', () => {
    // The tree re-derives every unlock the grid justifies, so starting empty
    // costs the player nothing.
    expect(migrateProfile(v2Profile, NOW).profile.unlockedNodeIds).toEqual([]);
  });

  it('does not lose the streak', () => {
    const { profile } = migrateProfile(v2Profile, NOW);
    expect(profile.streak).toEqual({
      current: 21,
      longest: 34,
      lastCompletedDay: '2026-01-14',
    });
  });

  it('does not lose XP, attempts or practice days', () => {
    const { profile } = migrateProfile(v2Profile, NOW);
    expect(profile.totalXp).toBe(18_420);
    expect(profile.totalAttempts).toBe(133);
    expect(profile.practiceDays).toEqual(['2026-01-12', '2026-01-13', '2026-01-14']);
  });

  it('does not lose mastery cells or their tiers', () => {
    const { profile } = migrateProfile(v2Profile, NOW);

    expect(Object.keys(profile.cells)).toHaveLength(2);
    expect(profile.cells['scaleRunner:0:right']).toEqual({
      id: 'scaleRunner:0:right',
      tier: 'gold',
      meanComposite: 96.5,
      attempts: 27,
      lastPracticedDay: '2026-01-14',
      bestBpm: 120,
    });
    expect(profile.cells['scaleRunner:7:left']?.tier).toBe('bronze');
  });

  it('does not lose personal bests, including the archived ghost file', () => {
    const { profile } = migrateProfile(v2Profile, NOW);
    expect(profile.records['scaleRunner:0:right']).toEqual(
      v2Profile.records['scaleRunner:0:right']
    );
    expect(personalBestArchiveFile(profile, 'scaleRunner:0:right')).toBe(
      '2026-01-10-scaleRunner.mid'
    );
  });

  it('does not reinterpret existing settings, including the latency offset', () => {
    // Silently resetting a measured latency offset would invalidate every
    // stored personal best.
    const { profile } = migrateProfile(v2Profile, NOW);
    expect(profile.settings).toEqual(v2Profile.settings);
  });

  it('preserves createdAt so the profile keeps its history', () => {
    expect(migrateProfile(v2Profile, NOW).profile.createdAt).toBe('2025-12-01T09:00:00.000Z');
  });

  it('changes nothing but the version and the fields the chain adds', () => {
    // The chain runs on to the current version, so `attemptLog` is added too.
    // Everything the player earned must survive both steps verbatim.
    const { profile } = migrateProfile(v2Profile, NOW);
    const { schemaVersion: _v, unlockedNodeIds: _u, attemptLog: _a, ...rest } = profile;
    const { schemaVersion: _v2, ...originalRest } = v2Profile;

    expect(rest).toEqual(originalRest);
  });

  it('keeps unlocks that a build with the field already wrote', () => {
    const withUnlocks = { ...v2Profile, unlockedNodeIds: ['foundation.geography'] };
    expect(migrateProfile(withUnlocks, NOW).profile.unlockedNodeIds).toEqual([
      'foundation.geography',
    ]);
  });

  it('repairs a malformed unlock list rather than failing to load', () => {
    const broken = { ...v2Profile, unlockedNodeIds: 'foundation.geography' };
    expect(migrateProfile(broken, NOW).profile.unlockedNodeIds).toEqual([]);
  });

  it('carries a version 1 profile all the way to the current version', () => {
    // Every Phase 2 migration has to chain: archivedFile, then unlocks, then
    // the attempt log.
    const v1 = {
      schemaVersion: 1,
      totalXp: 4200,
      streak: { current: 9, longest: 11, lastCompletedDay: '2026-01-14' },
      records: { 'scaleRunner:0:right': { composite: 88, grade: 'B' } },
    };
    const result = migrateProfile(v1, NOW);

    expect(result.applied).toEqual([1, 2, 3]);
    expect(result.profile.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(result.profile.totalXp).toBe(4200);
    expect(result.profile.streak.current).toBe(9);
    expect(result.profile.records['scaleRunner:0:right']?.archivedFile).toBeNull();
    expect(result.profile.unlockedNodeIds).toEqual([]);
  });

  it('is idempotent: a migrated profile does not migrate again', () => {
    const once = migrateProfile(v2Profile, NOW);
    const twice = migrateProfile(JSON.parse(JSON.stringify(once.profile)), NOW);

    expect(twice.applied).toEqual([]);
    expect(twice.profile).toEqual(once.profile);
  });
});

describe('coerceProfile', () => {
  it('repairs missing fields without discarding valid ones', () => {
    const partial = { totalXp: 700 };
    const profile = coerceProfile(partial, NOW);

    expect(profile.totalXp).toBe(700);
    expect(profile.settings).toEqual(DEFAULT_SETTINGS);
    expect(profile.cells).toEqual({});
  });

  it('rejects a negative XP total', () => {
    expect(coerceProfile({ totalXp: -500 }, NOW).totalXp).toBe(0);
  });

  it('rejects a non-numeric XP total', () => {
    expect(coerceProfile({ totalXp: 'lots' }, NOW).totalXp).toBe(0);
    expect(coerceProfile({ totalXp: Number.NaN }, NOW).totalXp).toBe(0);
  });

  it('repairs a longest streak lower than the current one', () => {
    const profile = coerceProfile(
      { streak: { current: 10, longest: 2, lastCompletedDay: '2026-01-14' } },
      NOW
    );
    expect(profile.streak.longest).toBe(10);
  });

  it('drops a malformed last-completed day', () => {
    const profile = coerceProfile({ streak: { current: 1, lastCompletedDay: 'yesterday' } }, NOW);
    expect(profile.streak.lastCompletedDay).toBeNull();
  });

  it('keys mastery cells by their map key, ignoring any stored id', () => {
    // The key is authoritative; a mismatched inner id would corrupt lookups.
    const profile = coerceProfile(
      { cells: { 'scaleRunner:0:right': { id: 'WRONG', tier: 'silver', attempts: 4 } } },
      NOW
    );
    expect(profile.cells['scaleRunner:0:right']?.id).toBe('scaleRunner:0:right');
    expect(profile.cells['scaleRunner:0:right']?.tier).toBe('silver');
  });

  it('falls back to no tier for an unknown tier value', () => {
    const profile = coerceProfile({ cells: { a: { tier: 'platinum' } } }, NOW);
    expect(profile.cells.a?.tier).toBe('none');
  });

  it('falls back to grade D for an unknown grade', () => {
    const profile = coerceProfile({ records: { a: { grade: 'Z', composite: 50 } } }, NOW);
    expect(profile.records.a?.grade).toBe('D');
  });

  it('clamps composite scores into 0-100', () => {
    const profile = coerceProfile(
      { records: { a: { composite: 5000 }, b: { composite: -20 } } },
      NOW
    );
    expect(profile.records.a?.composite).toBe(100);
    expect(profile.records.b?.composite).toBe(0);
  });

  it('keeps a plain archive filename on a record', () => {
    const profile = coerceProfile(
      { records: { a: { composite: 90, archivedFile: '2026-01-14T21-25-00-000Z-scaleRunner.mid' } } },
      NOW
    );
    expect(profile.records.a?.archivedFile).toBe('2026-01-14T21-25-00-000Z-scaleRunner.mid');
  });

  it('defaults a missing archive filename to null', () => {
    expect(coerceProfile({ records: { a: { composite: 90 } } }, NOW).records.a?.archivedFile).toBeNull();
  });

  it('rejects an archive filename containing a path', () => {
    // The profile is hand-editable, so the renderer must not pass a traversal
    // attempt through to the archive reader even though the main process guards
    // it too.
    for (const hostile of [
      '../../etc/passwd',
      '/etc/passwd',
      'sub/dir.mid',
      'windows\\path.mid',
      '..',
      '',
    ]) {
      const profile = coerceProfile({ records: { a: { archivedFile: hostile } } }, NOW);
      expect(profile.records.a?.archivedFile, hostile).toBeNull();
    }
  });

  it('rejects a non-string archive filename', () => {
    for (const hostile of [42, true, {}, [], null]) {
      const profile = coerceProfile({ records: { a: { archivedFile: hostile } } }, NOW);
      expect(profile.records.a?.archivedFile).toBeNull();
    }
  });

  it('clamps the latency offset to a sane range', () => {
    // A corrupt offset of 10 seconds would make every note read as a miss.
    expect(
      coerceProfile({ settings: { inputLatencyOffsetMs: 10_000 } }, NOW).settings
        .inputLatencyOffsetMs
    ).toBe(500);
  });

  it('clamps master volume into 0-1', () => {
    expect(coerceProfile({ settings: { masterVolume: 9 } }, NOW).settings.masterVolume).toBe(1);
    expect(coerceProfile({ settings: { masterVolume: -2 } }, NOW).settings.masterVolume).toBe(0);
  });

  it('falls back to hybrid for an unknown sound mode', () => {
    expect(coerceProfile({ settings: { soundMode: 'quantum' } }, NOW).settings.soundMode).toBe(
      'hybrid'
    );
  });

  it('drops malformed practice days and de-duplicates the rest', () => {
    const profile = coerceProfile(
      { practiceDays: ['2026-01-13', 'not-a-day', '2026-01-13', 42, '2026-01-12'] },
      NOW
    );
    expect(profile.practiceDays).toEqual(['2026-01-12', '2026-01-13']);
  });

  it('survives practiceDays being the wrong type entirely', () => {
    expect(coerceProfile({ practiceDays: 'monday' }, NOW).practiceDays).toEqual([]);
  });

  it('keeps unlocked node ids, de-duplicated and sorted', () => {
    const profile = coerceProfile(
      { unlockedNodeIds: ['scales.sharpKeys', 'foundation.geography', 'scales.sharpKeys'] },
      NOW
    );
    expect(profile.unlockedNodeIds).toEqual(['foundation.geography', 'scales.sharpKeys']);
  });

  it('drops non-string and empty unlock ids', () => {
    const profile = coerceProfile({ unlockedNodeIds: ['ok', 42, null, '', {}] }, NOW);
    expect(profile.unlockedNodeIds).toEqual(['ok']);
  });

  it('keeps an unlock id the current tree does not define', () => {
    // A profile opened by a newer build and then downgraded must not lose its
    // unlocks; an unknown id is simply ignored when the tree is evaluated.
    expect(
      coerceProfile({ unlockedNodeIds: ['branch.fromTheFuture'] }, NOW).unlockedNodeIds
    ).toEqual(['branch.fromTheFuture']);
  });

  it('defaults the unlock list to empty', () => {
    expect(coerceProfile({}, NOW).unlockedNodeIds).toEqual([]);
  });
});

describe('withUnlockedNodes', () => {
  it('records a new unlock', () => {
    const profile = withUnlockedNodes(createProfile(NOW), ['foundation.geography']);
    expect(profile.unlockedNodeIds).toEqual(['foundation.geography']);
  });

  it('returns the same object when nothing is new', () => {
    // Called on every load, so it must not generate a write each time.
    const once = withUnlockedNodes(createProfile(NOW), ['a']);
    expect(withUnlockedNodes(once, ['a'])).toBe(once);
  });

  it('returns the same object for an empty list', () => {
    const profile = createProfile(NOW);
    expect(withUnlockedNodes(profile, [])).toBe(profile);
  });

  it('merges without duplicating', () => {
    let profile = withUnlockedNodes(createProfile(NOW), ['a', 'b']);
    profile = withUnlockedNodes(profile, ['b', 'c']);
    expect(profile.unlockedNodeIds).toEqual(['a', 'b', 'c']);
  });

  it('never removes an unlock', () => {
    // Re-locking a node the player was told they had opened is the one thing
    // this must never do.
    const profile = withUnlockedNodes(createProfile(NOW), ['a', 'b']);
    expect(withUnlockedNodes(profile, ['c']).unlockedNodeIds).toContain('a');
  });

  it('leaves the rest of the profile untouched', () => {
    const original = withRecord(createProfile(NOW), {
      cellId: 'scaleRunner:0:right',
      bpm: 100,
      composite: 92,
      grade: 'A',
      evenness: 88,
      accuracy: 100,
      maxCombo: 20,
      achievedAt: NOW,
      archivedFile: null,
    });
    const updated = withUnlockedNodes(original, ['a']);

    expect(updated.records).toEqual(original.records);
    expect(updated.totalXp).toBe(original.totalXp);
  });
});

describe('attempt log', () => {
  const entry: AttemptLogEntry = {
    at: '2026-01-15T19:30:00.000Z',
    day: '2026-01-15',
    cellId: 'scaleRunner:0:right',
    bpm: 90,
    composite: 88.5,
    grade: 'B',
    evenness: 80,
    accuracy: 95,
    xp: 210,
  };

  it('starts empty for a new profile', () => {
    expect(createProfile(NOW).attemptLog).toEqual([]);
  });

  it('appends in order, oldest first', () => {
    let profile = withAttemptLogEntry(createProfile(NOW), entry);
    profile = withAttemptLogEntry(profile, { ...entry, day: '2026-01-16', composite: 91 });

    expect(profile.attemptLog.map((e) => e.day)).toEqual(['2026-01-15', '2026-01-16']);
  });

  it('keeps repeated attempts on the same day', () => {
    // Unlike practiceDays, the log is per attempt, not per day.
    let profile = withAttemptLogEntry(createProfile(NOW), entry);
    profile = withAttemptLogEntry(profile, entry);
    expect(profile.attemptLog).toHaveLength(2);
  });

  it('trims the oldest entries once the cap is reached', () => {
    let profile = createProfile(NOW);
    for (let i = 0; i < ATTEMPT_LOG_LIMIT + 25; i += 1) {
      profile = withAttemptLogEntry(profile, { ...entry, xp: i });
    }

    expect(profile.attemptLog).toHaveLength(ATTEMPT_LOG_LIMIT);
    // The newest attempt survives; the oldest are the ones dropped.
    expect(profile.attemptLog.at(-1)?.xp).toBe(ATTEMPT_LOG_LIMIT + 24);
    expect(profile.attemptLog[0]?.xp).toBe(25);
  });

  it('drops a stored entry with no usable day key', () => {
    const profile = coerceProfile(
      {
        attemptLog: [
          entry,
          { ...entry, day: 'yesterday' },
          { ...entry, day: undefined },
          { ...entry, day: 20_260_115 },
        ],
      },
      NOW
    );
    expect(profile.attemptLog).toHaveLength(1);
  });

  it('drops a stored entry with no cell id', () => {
    const profile = coerceProfile({ attemptLog: [{ ...entry, cellId: '' }, entry] }, NOW);
    expect(profile.attemptLog).toHaveLength(1);
  });

  it('repairs out-of-range numbers rather than dropping the entry', () => {
    const profile = coerceProfile(
      {
        attemptLog: [
          { ...entry, composite: 5000, accuracy: -10, evenness: Number.NaN, bpm: -90, xp: -5 },
        ],
      },
      NOW
    );
    const repaired = profile.attemptLog[0];

    expect(repaired?.composite).toBe(100);
    expect(repaired?.accuracy).toBe(0);
    expect(repaired?.evenness).toBe(0);
    expect(repaired?.bpm).toBe(0);
    expect(repaired?.xp).toBe(0);
  });

  it('falls back to grade D for an unknown grade', () => {
    expect(coerceProfile({ attemptLog: [{ ...entry, grade: 'Z' }] }, NOW).attemptLog[0]?.grade).toBe(
      'D'
    );
  });

  it('synthesises a timestamp from the day when one is missing', () => {
    const profile = coerceProfile({ attemptLog: [{ ...entry, at: undefined }] }, NOW);
    expect(profile.attemptLog[0]?.at).toBe('2026-01-15T00:00:00.000Z');
  });

  it('survives the log being the wrong type entirely', () => {
    expect(coerceProfile({ attemptLog: 'lots of practice' }, NOW).attemptLog).toEqual([]);
    expect(coerceProfile({ attemptLog: { a: 1 } }, NOW).attemptLog).toEqual([]);
  });

  it('caps an oversized stored log, keeping the most recent entries', () => {
    const oversized = Array.from({ length: ATTEMPT_LOG_LIMIT + 10 }, (_, i) => ({
      ...entry,
      xp: i,
    }));
    const profile = coerceProfile({ attemptLog: oversized }, NOW);

    expect(profile.attemptLog).toHaveLength(ATTEMPT_LOG_LIMIT);
    expect(profile.attemptLog.at(-1)?.xp).toBe(ATTEMPT_LOG_LIMIT + 9);
  });
});

describe('personal bests', () => {
  const record: DrillRecord = {
    cellId: 'scaleRunner:0:right',
    bpm: 90,
    composite: 88,
    grade: 'B',
    evenness: 80,
    accuracy: 95,
    maxCombo: 15,
    achievedAt: NOW,
    archivedFile: '2026-01-15T10-00-00-000Z-scaleRunner.mid',
  };

  it('treats a first attempt as a personal best', () => {
    expect(isPersonalBest(createProfile(NOW), 'scaleRunner:0:right', 40)).toBe(true);
  });

  it('recognises an improvement', () => {
    const profile = withRecord(createProfile(NOW), record);
    expect(isPersonalBest(profile, record.cellId, 89)).toBe(true);
  });

  it('rejects an equal or worse attempt', () => {
    const profile = withRecord(createProfile(NOW), record);
    expect(isPersonalBest(profile, record.cellId, 88)).toBe(false);
    expect(isPersonalBest(profile, record.cellId, 50)).toBe(false);
  });

  it('does not overwrite a better stored record', () => {
    const profile = withRecord(createProfile(NOW), record);
    const worse = { ...record, composite: 60, grade: 'C' as const };
    expect(withRecord(profile, worse).records[record.cellId]?.composite).toBe(88);
  });

  it('keeps records for different cells independent', () => {
    let profile = withRecord(createProfile(NOW), record);
    profile = withRecord(profile, { ...record, cellId: 'scaleRunner:7:right', composite: 70 });

    expect(Object.keys(profile.records)).toHaveLength(2);
    expect(profile.records['scaleRunner:7:right']?.composite).toBe(70);
  });

  it('stores the archived filename alongside the best', () => {
    const profile = withRecord(createProfile(NOW), record);
    expect(personalBestArchiveFile(profile, record.cellId)).toBe(
      '2026-01-15T10-00-00-000Z-scaleRunner.mid'
    );
  });

  it('replaces the archived filename when the best is beaten', () => {
    // The ghost must always be the performance the score describes.
    let profile = withRecord(createProfile(NOW), record);
    profile = withRecord(profile, {
      ...record,
      composite: 94,
      archivedFile: '2026-01-16T09-00-00-000Z-scaleRunner.mid',
    });

    expect(personalBestArchiveFile(profile, record.cellId)).toBe(
      '2026-01-16T09-00-00-000Z-scaleRunner.mid'
    );
  });

  it('clears the archived filename when a better attempt could not be archived', () => {
    // Carrying the old filename forward would attach a ghost to a performance it
    // does not belong to, which is worse than having no ghost.
    let profile = withRecord(createProfile(NOW), record);
    profile = withRecord(profile, { ...record, composite: 94, archivedFile: null });

    expect(personalBestArchiveFile(profile, record.cellId)).toBeNull();
  });

  it('keeps the old filename when the new attempt is not a best', () => {
    let profile = withRecord(createProfile(NOW), record);
    profile = withRecord(profile, { ...record, composite: 40, archivedFile: 'worse.mid' });

    expect(personalBestArchiveFile(profile, record.cellId)).toBe(
      '2026-01-15T10-00-00-000Z-scaleRunner.mid'
    );
  });

  it('reports no archive file for a cell with no record', () => {
    expect(personalBestArchiveFile(createProfile(NOW), 'scaleRunner:5:left')).toBeNull();
  });
});

describe('withPracticeDay', () => {
  it('adds a new day', () => {
    expect(withPracticeDay(createProfile(NOW), '2026-01-15').practiceDays).toEqual(['2026-01-15']);
  });

  it('does not duplicate a day already recorded', () => {
    const once = withPracticeDay(createProfile(NOW), '2026-01-15');
    expect(withPracticeDay(once, '2026-01-15').practiceDays).toEqual(['2026-01-15']);
  });

  it('keeps days sorted', () => {
    let profile = withPracticeDay(createProfile(NOW), '2026-01-15');
    profile = withPracticeDay(profile, '2026-01-13');
    expect(profile.practiceDays).toEqual(['2026-01-13', '2026-01-15']);
  });
});

describe('export and import', () => {
  it('round-trips a profile without loss', () => {
    let original = createProfile(NOW);
    original = withPracticeDay(original, '2026-01-15');
    original = withRecord(original, {
      cellId: 'scaleRunner:0:right',
      bpm: 100,
      composite: 94.5,
      grade: 'A',
      evenness: 88,
      accuracy: 100,
      maxCombo: 30,
      achievedAt: NOW,
      archivedFile: '2026-01-15T10-00-00-000Z-scaleRunner.mid',
    });

    const imported = importProfile(exportProfile(original), NOW);

    expect(imported.error).toBeNull();
    expect(imported.profile).toEqual(original);
  });

  it('reports unreadable JSON without blaming the player', () => {
    const result = importProfile('{ not json', NOW);
    expect(result.profile).toBeNull();
    expect(result.error).toContain('not readable JSON');
  });

  it('rejects JSON that is not an object', () => {
    expect(importProfile('[1,2,3]', NOW).profile).toBeNull();
    expect(importProfile('"hello"', NOW).profile).toBeNull();
  });

  it('refuses a profile exported by a newer build', () => {
    const future = JSON.stringify({ schemaVersion: CURRENT_SCHEMA_VERSION + 1 });
    const result = importProfile(future, NOW);

    expect(result.profile).toBeNull();
    expect(result.error).toContain('newer version');
  });

  it('imports and migrates a legacy export', () => {
    const legacy = JSON.stringify({ totalXp: 800, streak: { current: 4, longest: 4 } });
    const result = importProfile(legacy, NOW);

    expect(result.error).toBeNull();
    expect(result.profile?.totalXp).toBe(800);
    expect(result.profile?.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('produces human-diffable JSON', () => {
    expect(exportProfile(createProfile(NOW))).toContain('\n  ');
  });
});
