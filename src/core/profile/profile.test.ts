import { describe, expect, it } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  coerceProfile,
  createProfile,
  exportProfile,
  importProfile,
  isPersonalBest,
  migrateProfile,
  withPracticeDay,
  withRecord,
  withUnlockedNodes,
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

    expect(result.applied).toEqual([0, 1]);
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

describe('migration 1 -> 2 (skill-tree unlocks)', () => {
  /**
   * A realistic version 1 profile: a player 21 days into a streak with real XP,
   * a partly-filled mastery grid and a personal best. Nothing about adding
   * skill-tree unlocks may cost them any of it.
   */
  const v1Profile = {
    schemaVersion: 1,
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

  it('applies exactly the 1 -> 2 migration', () => {
    const result = migrateProfile(v1Profile, NOW);
    expect(result.applied).toEqual([1]);
    expect(result.reset).toBeNull();
    expect(result.profile.schemaVersion).toBe(2);
  });

  it('introduces an empty unlock list', () => {
    // The tree re-derives every unlock the grid justifies, so starting empty
    // costs the player nothing.
    expect(migrateProfile(v1Profile, NOW).profile.unlockedNodeIds).toEqual([]);
  });

  it('does not lose the streak', () => {
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.streak).toEqual({
      current: 21,
      longest: 34,
      lastCompletedDay: '2026-01-14',
    });
  });

  it('does not lose XP, attempts or practice days', () => {
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.totalXp).toBe(18_420);
    expect(profile.totalAttempts).toBe(133);
    expect(profile.practiceDays).toEqual(['2026-01-12', '2026-01-13', '2026-01-14']);
  });

  it('does not lose mastery cells or their tiers', () => {
    const { profile } = migrateProfile(v1Profile, NOW);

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

  it('does not lose personal bests', () => {
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.records['scaleRunner:0:right']).toEqual(v1Profile.records['scaleRunner:0:right']);
  });

  it('does not reinterpret existing settings, including the latency offset', () => {
    // Silently resetting a measured latency offset would invalidate every
    // stored personal best.
    const { profile } = migrateProfile(v1Profile, NOW);
    expect(profile.settings).toEqual(v1Profile.settings);
  });

  it('preserves createdAt so the profile keeps its history', () => {
    expect(migrateProfile(v1Profile, NOW).profile.createdAt).toBe('2025-12-01T09:00:00.000Z');
  });

  it('changes nothing but the version and the new field', () => {
    const { profile } = migrateProfile(v1Profile, NOW);
    const { schemaVersion: _v, unlockedNodeIds: _u, ...rest } = profile;
    const { schemaVersion: _v1, ...originalRest } = v1Profile;

    expect(rest).toEqual(originalRest);
  });

  it('keeps unlocks that a build with the field already wrote', () => {
    const withUnlocks = { ...v1Profile, unlockedNodeIds: ['foundation.geography'] };
    expect(migrateProfile(withUnlocks, NOW).profile.unlockedNodeIds).toEqual([
      'foundation.geography',
    ]);
  });

  it('repairs a malformed unlock list rather than failing to load', () => {
    const broken = { ...v1Profile, unlockedNodeIds: 'foundation.geography' };
    expect(migrateProfile(broken, NOW).profile.unlockedNodeIds).toEqual([]);
  });

  it('is idempotent: a migrated profile does not migrate again', () => {
    const once = migrateProfile(v1Profile, NOW);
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
    expect(coerceProfile({ unlockedNodeIds: ['branch.fromTheFuture'] }, NOW).unlockedNodeIds).toEqual(
      ['branch.fromTheFuture']
    );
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
    });
    const updated = withUnlockedNodes(original, ['a']);

    expect(updated.records).toEqual(original.records);
    expect(updated.totalXp).toBe(original.totalXp);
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
