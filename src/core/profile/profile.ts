/**
 * The player profile: schema, defaults, migration and validation.
 *
 * This is the one file in the app where a mistake is unrecoverable. A bug in
 * scoring costs one attempt; a bug here can destroy a 40-day streak and every
 * mastery star the player has earned. Three rules follow from that:
 *
 *  1. **Every profile carries a `schemaVersion`.** Version 1 ships with a
 *     working migration hook already in place, so the path is exercised from
 *     day one instead of being invented under pressure at version 2.
 *  2. **Loading never throws.** Unknown, corrupt or partial data degrades to a
 *     valid profile rather than a crash on the home screen. A player who cannot
 *     open the app has lost everything regardless of what is on disk.
 *  3. **Unknown future versions are refused, not coerced.** Downgrading a
 *     profile written by a newer build would silently discard fields; the
 *     honest response is to keep the file untouched and start fresh in memory.
 *
 * Pure module: no I/O. `game/profileStore` handles the actual reading and
 * writing through the preload bridge.
 */

import type { Grade } from '../scoring/scoring';
import type { MasteryCell } from '../progression/mastery';
import type { StreakState } from '../progression/streak';
import { INITIAL_STREAK } from '../progression/streak';

/** Bump this whenever the persisted shape changes, and add a migration. */
export const CURRENT_SCHEMA_VERSION = 4;

/**
 * One completed attempt, kept for the stats screens.
 *
 * `records` holds only personal bests and `practiceDays` only day keys, so
 * neither can answer "how did this key improve over the last month" or "what did
 * I actually play on Tuesday". This log is the minimum extra history that makes
 * the calendar heatmap, the per-key charts and the session list possible.
 *
 * Both a timestamp and a day key are stored, and that is deliberate: `at` is UTC
 * and orders attempts within a session, while `day` is the player's *local* day
 * and is the only thing calendar work may use. Deriving one from the other would
 * make a late-evening session land on the wrong square of the heatmap.
 */
export interface AttemptLogEntry {
  /** ISO timestamp, for ordering and session grouping. */
  readonly at: string;
  /** Local day key, authoritative for anything calendar-shaped. */
  readonly day: string;
  readonly cellId: string;
  readonly bpm: number;
  readonly composite: number;
  readonly grade: Grade;
  readonly evenness: number;
  readonly accuracy: number;
  readonly xp: number;
}

/**
 * How many attempts to keep.
 *
 * The profile is rewritten after every attempt, so this log cannot grow without
 * bound. At the planned ~3 attempts a day this is a few years of history, and
 * the stats screens degrade gracefully once the oldest entries fall off:
 * `practiceDays` still remembers that a day was practised even after its
 * attempts have been trimmed.
 */
export const ATTEMPT_LOG_LIMIT = 2000;

export interface DrillRecord {
  /** Mastery cell id this best belongs to, e.g. `scaleRunner:0:right`. */
  readonly cellId: string;
  readonly bpm: number;
  readonly composite: number;
  readonly grade: Grade;
  readonly evenness: number;
  readonly accuracy: number;
  readonly maxCombo: number;
  readonly achievedAt: string;
  /**
   * Filename of this attempt in the MIDI archive, for ghost replay.
   *
   * This exists because the archive index cannot identify *which* file a
   * personal best came from. Its entries carry only `drillId` — `scaleRunner`,
   * not `scaleRunner:0:right` — so key and hand are absent, and two attempts in
   * different keys at the same tempo are indistinguishable in it. Matching on
   * `composite` and `savedAt` would be a guess dressed up as a lookup, and a
   * ghost of the wrong key is worse than no ghost at all.
   *
   * `null` for a record written before this field existed, or when archiving
   * failed (no preload bridge, or a disk error). The UI must treat `null` as
   * "no ghost available", never as an error.
   */
  readonly archivedFile: string | null;
}

export interface ProfileSettings {
  /**
   * Measured input latency, subtracted from every played onset when scoring.
   * Persisted from day one so the Phase 2 calibration wizard has somewhere to
   * write to without a migration.
   */
  readonly inputLatencyOffsetMs: number;
  /** Hybrid: the piano voices the player. See the plan's audio strategy. */
  readonly soundMode: 'hybrid' | 'appVoiced';
  readonly metronomeEnabled: boolean;
  readonly adaptiveMusicEnabled: boolean;
  readonly sfxEnabled: boolean;
  readonly masterVolume: number;
  /** Preferred MIDI input id, or `null` to listen to every input. */
  readonly preferredMidiDeviceId: string | null;
  readonly countOffBeats: number;
}

export interface Profile {
  readonly schemaVersion: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly totalXp: number;
  readonly streak: StreakState;
  /** Mastery grid, keyed by cell id. */
  readonly cells: Readonly<Record<string, MasteryCell>>;
  /** Personal bests, keyed by cell id. */
  readonly records: Readonly<Record<string, DrillRecord>>;
  readonly settings: ProfileSettings;
  /** Total attempts ever completed, for the stats screen. */
  readonly totalAttempts: number;
  /** Day keys on which the player practised, for the calendar heatmap. */
  readonly practiceDays: readonly string[];
  /**
   * Skill-tree nodes the player has opened.
   *
   * Stored rather than recomputed from the mastery grid on every load, because
   * unlocks must be sticky: if the tree's requirements are ever retuned, a node
   * the player was already told they had opened must not silently close again.
   * `core/progression/skillTree` treats this list as authoritative and only ever
   * adds to it.
   */
  readonly unlockedNodeIds: readonly string[];
  /**
   * Recent completed attempts, oldest first, capped at `ATTEMPT_LOG_LIMIT`.
   * Feeds the per-key progress charts and the session history.
   */
  readonly attemptLog: readonly AttemptLogEntry[];
}

export const DEFAULT_SETTINGS: ProfileSettings = {
  inputLatencyOffsetMs: 0,
  soundMode: 'hybrid',
  metronomeEnabled: true,
  adaptiveMusicEnabled: true,
  sfxEnabled: true,
  masterVolume: 0.9,
  preferredMidiDeviceId: null,
  countOffBeats: 4,
};

/** A fresh profile. `now` is injected so this module stays pure. */
export function createProfile(now: string): Profile {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now,
    totalXp: 0,
    streak: INITIAL_STREAK,
    cells: {},
    records: {},
    settings: DEFAULT_SETTINGS,
    totalAttempts: 0,
    practiceDays: [],
    unlockedNodeIds: [],
    attemptLog: [],
  };
}

/* -------------------------------------------------------------------------- */
/* Migration                                                                  */
/* -------------------------------------------------------------------------- */

/** Transforms a profile one version forward. */
export type Migration = (profile: Record<string, unknown>) => Record<string, unknown>;

/**
 * Migrations keyed by the version they upgrade *from*.
 *
 * Version 0 covers any profile written before versioning existed. It is not
 * hypothetical bookkeeping: it means an early build's profile still loads, and
 * more importantly it means the migration machinery is exercised and tested
 * before it is ever needed in anger.
 */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {
  0: (profile) => ({
    ...profile,
    schemaVersion: 1,
    // Anything missing is filled by `coerceProfile` immediately afterwards, so
    // a migration only has to handle genuine reshaping.
  }),

  /**
   * 1 → 2: personal bests gained `archivedFile`, so ghost replay can find the
   * `.mid` a record came from.
   *
   * Existing records get `null` rather than a guessed filename. A v1 profile
   * genuinely does not know which archived file its best was, and inventing a
   * plausible one would replay the wrong performance. Those records simply have
   * no ghost until the player beats them, which is honest and self-healing.
   *
   * Everything else — streak, XP, cells, practice days, settings — is carried
   * through untouched.
   */
  1: (profile) => {
    const records = profile.records;
    const migrated: Record<string, unknown> = {};

    if (typeof records === 'object' && records !== null && !Array.isArray(records)) {
      for (const [id, value] of Object.entries(records as Record<string, unknown>)) {
        migrated[id] =
          typeof value === 'object' && value !== null && !Array.isArray(value)
            ? { ...(value as Record<string, unknown>), archivedFile: null }
            : value;
      }
    }

    return { ...profile, schemaVersion: 2, records: migrated };
  },

  /**
   * 2 -> 3: the skill tree gained persisted unlocks.
   *
   * Purely additive. Every existing field is spread through untouched, so a
   * streak, an XP total, a mastery grid and a set of personal bests all survive
   * verbatim; only `unlockedNodeIds` is introduced, and only when absent. An
   * existing value is preserved rather than reset, because a profile written by
   * a build that already had the field must not lose its unlocks to a migration
   * that was only ever meant to add one.
   *
   * The tree re-derives every unlock the current grid justifies on the next
   * evaluation, so an empty list here costs the player nothing.
   */
  2: (profile) => ({
    ...profile,
    schemaVersion: 3,
    unlockedNodeIds: Array.isArray(profile.unlockedNodeIds) ? profile.unlockedNodeIds : [],
  }),

  /**
   * 3 → 4: adds `attemptLog` for the stats screens.
   *
   * Purely additive. There is no way to reconstruct per-attempt history from an
   * older profile — the information was never stored — so the log starts empty
   * rather than being fabricated from personal bests, which would invent
   * attempts that never happened and put fake points on every chart. Existing
   * `practiceDays` still drives the calendar heatmap, so an upgrading player
   * keeps their history where it exists.
   */
  3: (profile) => ({
    ...profile,
    schemaVersion: 4,
    attemptLog: Array.isArray(profile.attemptLog) ? profile.attemptLog : [],
  }),
};

export interface MigrationResult {
  readonly profile: Profile;
  /** Versions actually applied, oldest first. Empty when already current. */
  readonly applied: readonly number[];
  /** Set when the stored data could not be used and a fresh profile was made. */
  readonly reset: 'corrupt' | 'futureVersion' | 'missing' | null;
}

/**
 * Loads a stored profile, migrating and repairing it as needed.
 *
 * Never throws. The worst outcome is a fresh profile plus a `reset` reason the
 * UI can surface honestly, which is strictly better than an app that will not
 * open.
 */
export function migrateProfile(raw: unknown, now: string): MigrationResult {
  if (raw === null || raw === undefined) {
    return { profile: createProfile(now), applied: [], reset: 'missing' };
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { profile: createProfile(now), applied: [], reset: 'corrupt' };
  }

  const data = { ...(raw as Record<string, unknown>) };

  const storedVersion =
    typeof data.schemaVersion === 'number' && Number.isInteger(data.schemaVersion)
      ? data.schemaVersion
      : 0;

  // A profile from a newer build. Coercing it would silently drop fields the
  // newer build depends on, so the file is left alone and this session runs on
  // a fresh profile instead.
  if (storedVersion > CURRENT_SCHEMA_VERSION) {
    return { profile: createProfile(now), applied: [], reset: 'futureVersion' };
  }

  let working = data;
  const applied: number[] = [];

  for (let version = storedVersion; version < CURRENT_SCHEMA_VERSION; version += 1) {
    const migration = MIGRATIONS[version];
    if (migration === undefined) {
      // A gap in the migration chain is a programming error, not player data
      // corruption, but it must still not crash the app.
      return { profile: createProfile(now), applied, reset: 'corrupt' };
    }
    working = migration(working);
    applied.push(version);
  }

  return { profile: coerceProfile(working, now), applied, reset: null };
}

/* -------------------------------------------------------------------------- */
/* Coercion                                                                   */
/* -------------------------------------------------------------------------- */

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function coerceStreak(value: unknown): StreakState {
  const raw = asRecord(value);
  const current = Math.max(0, Math.floor(asNumber(raw.current, 0)));
  const longest = Math.max(0, Math.floor(asNumber(raw.longest, 0)));
  const lastCompletedDay = raw.lastCompletedDay;

  return {
    current,
    // The longest streak can never be less than the current one; a stored file
    // claiming otherwise is repaired rather than trusted.
    longest: Math.max(longest, current),
    lastCompletedDay:
      typeof lastCompletedDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lastCompletedDay)
        ? lastCompletedDay
        : null,
  };
}

const VALID_TIERS = new Set(['none', 'bronze', 'silver', 'gold']);

function coerceCell(id: string, value: unknown): MasteryCell {
  const raw = asRecord(value);
  const tier = raw.tier;
  const lastPracticedDay = raw.lastPracticedDay;

  return {
    id,
    tier:
      typeof tier === 'string' && VALID_TIERS.has(tier)
        ? (tier as MasteryCell['tier'])
        : 'none',
    meanComposite: clamp(asNumber(raw.meanComposite, 0), 0, 100),
    attempts: Math.max(0, Math.floor(asNumber(raw.attempts, 0))),
    lastPracticedDay:
      typeof lastPracticedDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lastPracticedDay)
        ? lastPracticedDay
        : null,
    bestBpm: Math.max(0, asNumber(raw.bestBpm, 0)),
  };
}

const VALID_GRADES = new Set(['S', 'A', 'B', 'C', 'D']);

function coerceRecord(cellId: string, value: unknown): DrillRecord {
  const raw = asRecord(value);
  const grade = raw.grade;
  const archivedFile = raw.archivedFile;

  return {
    cellId,
    bpm: Math.max(0, asNumber(raw.bpm, 0)),
    composite: clamp(asNumber(raw.composite, 0), 0, 100),
    grade: typeof grade === 'string' && VALID_GRADES.has(grade) ? (grade as Grade) : 'D',
    evenness: clamp(asNumber(raw.evenness, 0), 0, 100),
    accuracy: clamp(asNumber(raw.accuracy, 0), 0, 100),
    maxCombo: Math.max(0, Math.floor(asNumber(raw.maxCombo, 0))),
    achievedAt: asString(raw.achievedAt, ''),
    // A filename is only usable if it is a plain name. Anything containing a
    // path separator is rejected here as well as in the main process, so a
    // hand-edited profile cannot aim the archive reader outside its directory.
    archivedFile: isSafeArchiveName(archivedFile) ? archivedFile : null,
  };
}

/**
 * True for a bare archive filename with no path in it.
 *
 * The main process guards `readRecording` too; this is the second of the two
 * checks, because the profile is a file the player can edit by hand and the
 * renderer should not be sending it obviously bad values in the first place.
 */
function isSafeArchiveName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('..')
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const DAY_KEY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Repairs one attempt-log entry, or returns `null` if it cannot be trusted.
 *
 * An entry with no day key is dropped rather than defaulted: a stats chart is
 * better one point short than plotted against a day the player never practised.
 */
function coerceAttemptLogEntry(value: unknown): AttemptLogEntry | null {
  const raw = asRecord(value);

  const day = raw.day;
  if (typeof day !== 'string' || !DAY_KEY_SHAPE.test(day)) return null;

  const cellId = raw.cellId;
  if (typeof cellId !== 'string' || cellId === '') return null;

  const grade = raw.grade;

  return {
    at: asString(raw.at, `${day}T00:00:00.000Z`),
    day,
    cellId,
    bpm: Math.max(0, asNumber(raw.bpm, 0)),
    composite: clamp(asNumber(raw.composite, 0), 0, 100),
    grade: typeof grade === 'string' && VALID_GRADES.has(grade) ? (grade as Grade) : 'D',
    evenness: clamp(asNumber(raw.evenness, 0), 0, 100),
    accuracy: clamp(asNumber(raw.accuracy, 0), 0, 100),
    xp: Math.max(0, Math.round(asNumber(raw.xp, 0))),
  };
}

function coerceSettings(value: unknown): ProfileSettings {
  const raw = asRecord(value);
  const soundMode = raw.soundMode;
  const deviceId = raw.preferredMidiDeviceId;

  return {
    inputLatencyOffsetMs: clamp(
      asNumber(raw.inputLatencyOffsetMs, DEFAULT_SETTINGS.inputLatencyOffsetMs),
      -500,
      500
    ),
    soundMode: soundMode === 'appVoiced' ? 'appVoiced' : 'hybrid',
    metronomeEnabled: asBoolean(raw.metronomeEnabled, DEFAULT_SETTINGS.metronomeEnabled),
    adaptiveMusicEnabled: asBoolean(
      raw.adaptiveMusicEnabled,
      DEFAULT_SETTINGS.adaptiveMusicEnabled
    ),
    sfxEnabled: asBoolean(raw.sfxEnabled, DEFAULT_SETTINGS.sfxEnabled),
    masterVolume: clamp(asNumber(raw.masterVolume, DEFAULT_SETTINGS.masterVolume), 0, 1),
    preferredMidiDeviceId: typeof deviceId === 'string' ? deviceId : null,
    countOffBeats: clamp(
      Math.floor(asNumber(raw.countOffBeats, DEFAULT_SETTINGS.countOffBeats)),
      0,
      8
    ),
  };
}

/**
 * Repairs an arbitrary object into a valid `Profile`.
 *
 * Field by field rather than a blanket cast: a hand-edited or truncated file
 * loses only the fields it actually broke, instead of the whole profile.
 */
export function coerceProfile(raw: unknown, now: string): Profile {
  const data = asRecord(raw);
  const fallback = createProfile(now);

  const cellsRaw = asRecord(data.cells);
  const cells: Record<string, MasteryCell> = {};
  for (const [id, value] of Object.entries(cellsRaw)) {
    cells[id] = coerceCell(id, value);
  }

  const recordsRaw = asRecord(data.records);
  const records: Record<string, DrillRecord> = {};
  for (const [id, value] of Object.entries(recordsRaw)) {
    records[id] = coerceRecord(id, value);
  }

  const practiceDaysRaw = data.practiceDays;
  const practiceDays = Array.isArray(practiceDaysRaw)
    ? practiceDaysRaw.filter(
        (day): day is string => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
      )
    : [];

  // Unknown ids are kept rather than dropped: a profile that has been opened by
  // a newer build and then downgraded should not lose its unlocks, and an id the
  // tree no longer defines is simply ignored when the tree is evaluated.
  const unlockedRaw = data.unlockedNodeIds;
  const unlockedNodeIds = Array.isArray(unlockedRaw)
    ? unlockedRaw.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];

  const attemptLogRaw = data.attemptLog;
  const attemptLog: AttemptLogEntry[] = [];
  if (Array.isArray(attemptLogRaw)) {
    for (const value of attemptLogRaw) {
      const entry = coerceAttemptLogEntry(value);
      if (entry !== null) attemptLog.push(entry);
    }
  }

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    createdAt: asString(data.createdAt, fallback.createdAt),
    updatedAt: asString(data.updatedAt, fallback.updatedAt),
    totalXp: Math.max(0, Math.floor(asNumber(data.totalXp, 0))),
    streak: coerceStreak(data.streak),
    cells,
    records,
    settings: coerceSettings(data.settings),
    totalAttempts: Math.max(0, Math.floor(asNumber(data.totalAttempts, 0))),
    practiceDays: [...new Set(practiceDays)].sort(),
    unlockedNodeIds: [...new Set(unlockedNodeIds)].sort(),
    // Oldest first, and trimmed from the front: a file that has grown past the
    // limit by hand keeps its most recent history, which is the useful half.
    attemptLog: attemptLog.slice(-ATTEMPT_LOG_LIMIT),
  };
}

/* -------------------------------------------------------------------------- */
/* Updates                                                                    */
/* -------------------------------------------------------------------------- */

/** True when an attempt beats the stored personal best for its cell. */
export function isPersonalBest(profile: Profile, cellId: string, composite: number): boolean {
  const existing = profile.records[cellId];
  return existing === undefined || composite > existing.composite;
}

/**
 * Records a personal best, leaving the profile untouched if it is not one.
 *
 * The new record's `archivedFile` replaces the old one outright, including when
 * it is `null`. Carrying the previous best's filename forward would leave the
 * profile claiming that a ghost belongs to a performance it does not, and
 * replaying the wrong attempt is worse than replaying none.
 */
export function withRecord(profile: Profile, record: DrillRecord): Profile {
  if (!isPersonalBest(profile, record.cellId, record.composite)) return profile;
  return {
    ...profile,
    records: { ...profile.records, [record.cellId]: record },
  };
}

/**
 * The archived filename of a cell's personal best, or `null` when there is none.
 *
 * `null` covers three honest cases the UI must treat identically: no attempt yet,
 * a record from before this field existed, and an attempt whose archiving failed.
 */
export function personalBestArchiveFile(profile: Profile, cellId: string): string | null {
  return profile.records[cellId]?.archivedFile ?? null;
}

/** Adds a practice day, keeping the list unique and sorted. */
export function withPracticeDay(profile: Profile, day: string): Profile {
  if (profile.practiceDays.includes(day)) return profile;
  return {
    ...profile,
    practiceDays: [...profile.practiceDays, day].sort(),
  };
}

/**
 * Records newly opened skill-tree nodes.
 *
 * Additive only — there is deliberately no way to remove an unlock. Returns the
 * same profile when nothing is new, so a caller can run this on every load
 * without generating a write on each one.
 */
export function withUnlockedNodes(profile: Profile, nodeIds: readonly string[]): Profile {
  const known = new Set(profile.unlockedNodeIds);
  const added = nodeIds.filter((id) => !known.has(id));
  if (added.length === 0) return profile;

  return {
    ...profile,
    unlockedNodeIds: [...new Set([...profile.unlockedNodeIds, ...added])].sort(),
  };
}

/**
 * Appends a completed attempt to the log, trimming the oldest entries.
 *
 * The cap is enforced here rather than at load, so the file on disk can never
 * grow past it in the first place. Trimming drops the *oldest* attempts: recent
 * form is what the charts and the scheduler care about.
 */
export function withAttemptLogEntry(profile: Profile, entry: AttemptLogEntry): Profile {
  return {
    ...profile,
    attemptLog: [...profile.attemptLog, entry].slice(-ATTEMPT_LOG_LIMIT),
  };
}

/* -------------------------------------------------------------------------- */
/* Export / import                                                            */
/* -------------------------------------------------------------------------- */

/** Serialises a profile for the export button. Pretty-printed to stay diffable. */
export function exportProfile(profile: Profile): string {
  return JSON.stringify(profile, null, 2);
}

export interface ImportResult {
  readonly profile: Profile | null;
  readonly error: string | null;
  readonly reset: MigrationResult['reset'];
}

/**
 * Parses an exported profile.
 *
 * Import is the one place a player can hand the app arbitrary text, so the
 * failure path is a message rather than an exception — and the message avoids
 * blaming them for picking the wrong file.
 */
export function importProfile(json: string, now: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return {
      profile: null,
      error: 'That file is not readable JSON. Pick a profile exported from Szopenator.',
      reset: null,
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      profile: null,
      error: 'That file does not look like a Szopenator profile.',
      reset: null,
    };
  }

  const result = migrateProfile(parsed, now);

  if (result.reset === 'futureVersion') {
    return {
      profile: null,
      error: 'That profile came from a newer version of Szopenator. Update, then import it.',
      reset: result.reset,
    };
  }

  return { profile: result.profile, error: null, reset: result.reset };
}
