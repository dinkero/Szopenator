/**
 * Session history: grouping attempts into sittings and pairing them with the
 * MIDI archive.
 *
 * A "session" is what the player remembers as one practice sitting, which is not
 * the same as a calendar day. Two sittings twelve hours apart on the same day are
 * two sessions, so grouping is by a gap in *time* with the day key as a hard
 * boundary. The day key stays authoritative for anything calendar-shaped,
 * because it is the only value computed in the player's local timezone.
 *
 * Attempts and archive entries are matched on their timestamps rather than a
 * shared id, because the two are written by different subsystems: the profile is
 * saved by `game/profileStore` and the `.mid` by `electron/storage`. Matching is
 * therefore best-effort and a missing file is normal — the archive may be absent
 * entirely when the preload bridge is not there.
 */

import type { Grade } from '../scoring/scoring';
import { dayLabel, isDayKey, type DayKey } from './days';
import { mean } from './series';

/** Attempt fields this module needs. Structurally satisfied by `AttemptLogEntry`. */
export interface SessionAttempt {
  readonly at: string;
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
 * An entry from the SMF archive index.
 *
 * Deliberately structural rather than importing the preload type: `core/` cannot
 * reach into `electron/`, and the archive is an optional input in any case.
 */
export interface ArchiveEntry {
  readonly file: string;
  readonly drillId: string;
  readonly savedAt: string;
  readonly bpm: number;
  readonly composite: number;
  readonly grade: string;
}

export interface SessionAttemptView {
  readonly at: string;
  readonly cellId: string;
  readonly bpm: number;
  readonly composite: number;
  readonly grade: Grade;
  readonly evenness: number;
  readonly accuracy: number;
  readonly xp: number;
  /** Archived `.mid` for this attempt, when one could be matched. */
  readonly archiveFile: string | null;
}

export interface PracticeSession {
  /** Stable id: the first attempt's timestamp. */
  readonly id: string;
  readonly day: DayKey;
  /** e.g. `17 Aug`, relative to today where the year matches. */
  readonly dayLabel: string;
  readonly startedAt: string;
  readonly endedAt: string;
  /** Wall-clock minutes from the first to the last attempt. Zero for one attempt. */
  readonly durationMinutes: number;
  readonly attempts: readonly SessionAttemptView[];
  readonly attemptCount: number;
  readonly meanComposite: number;
  readonly bestComposite: number;
  readonly bestGrade: Grade;
  readonly totalXp: number;
  /** Distinct cells practised, for "3 keys" style summaries. */
  readonly cellCount: number;
  /** Highest bpm reached in the session. */
  readonly topBpm: number;
}

/**
 * Gap after which a new sitting starts.
 *
 * 45 minutes: long enough to cover a pause for coffee inside one practice
 * session, short enough that a morning and an evening session do not merge.
 */
export const SESSION_GAP_MINUTES = 45;

const MS_PER_MINUTE = 60_000;

/** Milliseconds either side of an attempt in which an archive entry is considered its file. */
export const ARCHIVE_MATCH_TOLERANCE_MS = 120_000;

const GRADE_ORDER: readonly Grade[] = ['S', 'A', 'B', 'C', 'D'];

function betterGrade(a: Grade, b: Grade): Grade {
  return GRADE_ORDER.indexOf(a) <= GRADE_ORDER.indexOf(b) ? a : b;
}

/** Parses an ISO timestamp to epoch ms, or `null` when unusable. */
function timeOf(iso: string): number | null {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? null : value;
}

/** An attempt paired with its parsed timestamp, so it is only parsed once. */
interface Timed {
  readonly attempt: SessionAttempt;
  readonly time: number;
}

export interface SessionOptions {
  /** Archive index, for pairing attempts with their `.mid` files. */
  readonly archive?: readonly ArchiveEntry[];
  readonly gapMinutes?: number;
  /** Reference day, so labels omit a redundant current year. */
  readonly today?: DayKey;
  /** Cap on returned sessions, newest first. */
  readonly limit?: number;
}

/**
 * Groups attempts into sessions, newest session first.
 *
 * Attempts with an unusable day or timestamp are dropped rather than grouped
 * under a guess: a session list is a factual record, and an entry filed on the
 * wrong evening is worse than one that is absent.
 */
export function buildSessions(
  attempts: readonly SessionAttempt[],
  options: SessionOptions = {}
): PracticeSession[] {
  const gapMs = Math.max(1, options.gapMinutes ?? SESSION_GAP_MINUTES) * MS_PER_MINUTE;

  const usable = attempts
    .filter((a) => isDayKey(a.day) && timeOf(a.at) !== null)
    .map((a) => ({ attempt: a, time: timeOf(a.at) ?? 0 }))
    .sort((a, b) => a.time - b.time);

  const archiveByTime = indexArchive(options.archive ?? []);

  const groups: Timed[][] = [];
  // Held directly rather than re-read from the end of `groups`, so the previous
  // attempt is a plain value and needs no defensive narrowing.
  let currentGroup: Timed[] | null = null;
  let previous: Timed | null = null;

  for (const item of usable) {
    // Same sitting only if the previous attempt shares the day *and* falls
    // within the gap. The day check makes local midnight a hard boundary, so two
    // attempts minutes apart either side of it are never merged.
    const sameSitting =
      currentGroup !== null &&
      previous !== null &&
      previous.attempt.day === item.attempt.day &&
      item.time - previous.time <= gapMs;

    if (sameSitting && currentGroup !== null) {
      currentGroup.push(item);
    } else {
      currentGroup = [item];
      groups.push(currentGroup);
    }

    previous = item;
  }

  const sessions = groups.map((group) => summariseGroup(group, archiveByTime, options.today));

  // Newest first: the last thing the player did is the thing they came to see.
  sessions.reverse();

  const limit = options.limit;
  return limit === undefined ? sessions : sessions.slice(0, Math.max(0, limit));
}

function indexArchive(
  archive: readonly ArchiveEntry[]
): { time: number; entry: ArchiveEntry; used: boolean }[] {
  return archive
    .map((entry) => ({ time: timeOf(entry.savedAt), entry, used: false }))
    .filter((item): item is { time: number; entry: ArchiveEntry; used: boolean } => item.time !== null)
    .sort((a, b) => a.time - b.time);
}

/**
 * Finds the archive entry for an attempt.
 *
 * Nearest unclaimed entry within the tolerance, matched on composite where
 * possible. Each file is claimed at most once, so two attempts seconds apart
 * cannot both point at the same recording.
 */
function claimArchiveFile(
  index: { time: number; entry: ArchiveEntry; used: boolean }[],
  attempt: SessionAttempt
): string | null {
  const time = timeOf(attempt.at);
  if (time === null) return null;

  let best: { item: (typeof index)[number]; distance: number } | null = null;

  for (const item of index) {
    if (item.used) continue;
    const distance = Math.abs(item.time - time);
    if (distance > ARCHIVE_MATCH_TOLERANCE_MS) continue;

    // Prefer an entry whose score agrees; a coincidental neighbour usually will
    // not. Composite is rounded because it crosses a JSON boundary.
    const scoreMatches = Math.abs(item.entry.composite - attempt.composite) < 0.05;
    const rank = distance - (scoreMatches ? ARCHIVE_MATCH_TOLERANCE_MS : 0);

    if (best === null || rank < best.distance) best = { item, distance: rank };
  }

  if (best === null) return null;
  best.item.used = true;
  return best.item.entry.file;
}

function summariseGroup(
  group: readonly Timed[],
  archiveIndex: { time: number; entry: ArchiveEntry; used: boolean }[],
  today: DayKey | undefined
): PracticeSession {
  const first = group[0];
  const last = group.at(-1);
  // A group is only ever created with at least one member.
  if (first === undefined || last === undefined) {
    throw new Error('Unreachable: empty session group');
  }

  const views: SessionAttemptView[] = group.map(({ attempt }) => ({
    at: attempt.at,
    cellId: attempt.cellId,
    bpm: attempt.bpm,
    composite: attempt.composite,
    grade: attempt.grade,
    evenness: attempt.evenness,
    accuracy: attempt.accuracy,
    xp: attempt.xp,
    archiveFile: claimArchiveFile(archiveIndex, attempt),
  }));

  const composites = views.map((v) => v.composite);
  const day = first.attempt.day;

  return {
    id: first.attempt.at,
    day,
    dayLabel: dayLabel(day, today),
    startedAt: first.attempt.at,
    endedAt: last.attempt.at,
    durationMinutes: (last.time - first.time) / MS_PER_MINUTE,
    attempts: views,
    attemptCount: views.length,
    meanComposite: mean(composites) ?? 0,
    bestComposite: Math.max(...composites),
    bestGrade: views.reduce<Grade>((best, v) => betterGrade(best, v.grade), 'D'),
    totalXp: views.reduce((total, v) => total + v.xp, 0),
    cellCount: new Set(views.map((v) => v.cellId)).size,
    topBpm: Math.max(...views.map((v) => v.bpm)),
  };
}

export interface HistorySummary {
  readonly sessionCount: number;
  readonly attemptCount: number;
  readonly totalXp: number;
  readonly meanComposite: number | null;
  readonly bestComposite: number | null;
  /** Mean attempts per session, or `null` with no sessions. */
  readonly meanAttemptsPerSession: number | null;
  readonly lastSessionDay: DayKey | null;
}

/** Headline numbers for the history panel. */
export function summariseHistory(sessions: readonly PracticeSession[]): HistorySummary {
  if (sessions.length === 0) {
    return {
      sessionCount: 0,
      attemptCount: 0,
      totalXp: 0,
      meanComposite: null,
      bestComposite: null,
      meanAttemptsPerSession: null,
      lastSessionDay: null,
    };
  }

  const attemptCount = sessions.reduce((total, s) => total + s.attemptCount, 0);
  const composites = sessions.flatMap((s) => s.attempts.map((a) => a.composite));

  return {
    sessionCount: sessions.length,
    attemptCount,
    totalXp: sessions.reduce((total, s) => total + s.totalXp, 0),
    meanComposite: mean(composites),
    bestComposite: composites.length === 0 ? null : Math.max(...composites),
    meanAttemptsPerSession: attemptCount / sessions.length,
    // Sessions are newest first.
    lastSessionDay: sessions[0]?.day ?? null,
  };
}

/**
 * Archive entries that no attempt claimed.
 *
 * These are real recordings the log cannot explain — attempts that aged out of
 * the capped log, or files from a build before the log existed. Listing them
 * separately is honest: the recording exists and can still be opened, even
 * though its score is no longer in the profile.
 */
export function unmatchedArchiveEntries(
  attempts: readonly SessionAttempt[],
  archive: readonly ArchiveEntry[]
): ArchiveEntry[] {
  const index = indexArchive(archive);
  for (const attempt of attempts) claimArchiveFile(index, attempt);
  return index.filter((item) => !item.used).map((item) => item.entry);
}
