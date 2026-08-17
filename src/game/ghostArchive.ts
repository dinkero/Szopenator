/**
 * Loading a personal-best attempt out of the MIDI archive.
 *
 * This is the impure half of ghost replay: it talks to the preload bridge,
 * reads `.mid` bytes and hands them to the pure reader and the pure ghost
 * builder. Everything it returns is plain data.
 *
 * **Why the record carries a filename.** The archive index stores `drillId`,
 * `bpm`, `composite`, `grade` and `savedAt`. Personal bests are keyed by *cell*
 * id — `scaleRunner:0:right` — and `drillId` is only `scaleRunner`, so the index
 * knows neither the key nor the hand. Two attempts in different keys at the same
 * tempo are indistinguishable in it. Matching on `composite` and `savedAt`
 * instead would be a guess: composites collide, `savedAt` is written after the
 * record's `achievedAt`, and the two are not derived from the same clock read.
 * A ghost of the wrong key is worse than no ghost, so `DrillRecord.archivedFile`
 * was added (schema v2) and this module refuses to guess when it is absent.
 *
 * Failure is always a *reason*, never an exception. A missing bridge, a deleted
 * file and a pre-v2 record are all ordinary situations, and none of them may
 * interrupt a practice session.
 */

import {
  alignGhostToFirstNote,
  toGhostNotes,
  type GhostAttempt,
} from '../core/ghost/ghost';
import type { DrillRecord, Profile } from '../core/profile/profile';
import { readSmf } from '../midi/smfRead';

/** Why a ghost could not be loaded. Each maps to one honest sentence in the UI. */
export type GhostUnavailableReason =
  /** No personal best recorded for this cell yet. */
  | 'noRecord'
  /** A best exists, but it predates the archive link (a profile from v1). */
  | 'noArchiveLink'
  /** Running outside Electron: plain `vite`, or a test. */
  | 'noBridge'
  /** The record names a file the archive no longer has. */
  | 'fileMissing'
  /** The bytes are not a readable MIDI file. */
  | 'unreadable'
  /** The file read fine but contains no notes. */
  | 'empty'
  /** The bridge threw. */
  | 'error';

export interface GhostLoadResult {
  readonly attempt: GhostAttempt | null;
  readonly reason: GhostUnavailableReason | null;
  /** Filename the ghost came from, for display and for cache keys. */
  readonly file: string | null;
  /** Tempo the archived file declares, which may differ from today's drill. */
  readonly bpm: number | null;
  /** Non-fatal problems found while parsing. Usable ghost, imperfect file. */
  readonly warnings: readonly string[];
}

const UNAVAILABLE = (
  reason: GhostUnavailableReason,
  file: string | null = null
): GhostLoadResult => ({ attempt: null, reason, file, bpm: null, warnings: [] });

/**
 * Player-facing explanation of a missing ghost.
 *
 * Every line is neutral or forward-looking. Not having a ghost is a normal state
 * — most often it just means you have not set a best yet — and the copy must
 * never make it sound like something broke.
 */
export function describeGhostUnavailable(reason: GhostUnavailableReason): string {
  switch (reason) {
    case 'noRecord':
      return 'No ghost yet — your first clean run through this one becomes the ghost to chase.';
    case 'noArchiveLink':
      return 'This best was set before ghosts were recorded. Beat it once and the ghost appears.';
    case 'noBridge':
      return 'Ghost replay needs the desktop app, which is where the MIDI archive lives.';
    case 'fileMissing':
      return 'That best’s recording is no longer in the archive. Your next best will replace it.';
    case 'unreadable':
      return 'That recording could not be read back. Your next best will replace it.';
    case 'empty':
      return 'That recording has no notes in it. Your next best will replace it.';
    case 'error':
      return 'The archive could not be reached just now. Everything else still works.';
  }
}

/**
 * Reads one archived attempt and turns it into ghost notes.
 *
 * Exported separately from the profile lookup so a stats or history screen can
 * replay any archived attempt, not only the current best.
 */
export async function loadGhostFromFile(file: string): Promise<GhostLoadResult> {
  const archive = window.szopenator?.archive;
  // Absent under plain `vite` and in tests. Not an error: the app is simply not
  // running where the archive exists.
  if (archive === undefined) return UNAVAILABLE('noBridge', file);

  let bytes: Uint8Array | null;
  try {
    bytes = await archive.readRecording(file);
  } catch (error) {
    console.warn('Could not read an archived attempt:', error);
    return UNAVAILABLE('error', file);
  }

  if (bytes === null || bytes.length === 0) return UNAVAILABLE('fileMissing', file);

  // `readSmf` returns null only for bytes that are not a MIDI file at all;
  // truncation and corruption come back as warnings on a usable result.
  const smf = readSmf(bytes);
  if (smf === null) return UNAVAILABLE('unreadable', file);

  const attempt = toGhostNotes(smf.events, { endMs: smf.durationMs });
  if (attempt.notes.length === 0) {
    return { attempt: null, reason: 'empty', file, bpm: smf.initialBpm, warnings: smf.warnings };
  }

  return { attempt, reason: null, file, bpm: smf.initialBpm, warnings: smf.warnings };
}

/**
 * Loads the ghost for one personal-best record.
 *
 * Takes the record rather than the whole profile so a caller can depend on just
 * the archive link. The profile object is replaced on every XP award, and a
 * screen that reloaded the archive each time would hammer the disk mid-drill.
 *
 * `undefined` means the cell has never been attempted, which is a distinct and
 * much more common situation than a best with no recording.
 */
export async function loadGhostForRecord(
  record: DrillRecord | undefined
): Promise<GhostLoadResult> {
  if (record === undefined) return UNAVAILABLE('noRecord');

  // A record with no filename is a v1 best, or one whose archiving failed.
  // Guessing from the index would risk replaying a different key entirely.
  if (record.archivedFile === null) return UNAVAILABLE('noArchiveLink');

  return loadGhostFromFile(record.archivedFile);
}

/**
 * Loads the ghost for a mastery cell's personal best.
 *
 * Returns a reason rather than a ghost whenever the link is missing, which is
 * the normal case for a fresh profile and for any best set before schema v2.
 */
export async function loadPersonalBestGhost(
  profile: Profile,
  cellId: string
): Promise<GhostLoadResult> {
  return loadGhostForRecord(profile.records[cellId]);
}

/**
 * Places a loaded ghost on the current drill's timeline.
 *
 * Aligned on its first note rather than on time zero, because the count-off
 * length is a *setting*: a best recorded with a four-beat count-off would sit a
 * whole bar early against a drill configured with two. Aligning the first notes
 * makes the two performances comparable, which is the entire point of a ghost.
 *
 * The tempo is deliberately *not* rescaled. A ghost is a record of a real
 * performance; stretching it to today's tempo would invent timings the player
 * never played and turn the comparison into fiction. When the tempos differ the
 * caller should say so rather than pretend they match.
 */
export function placeGhostOnTimeline(
  attempt: GhostAttempt,
  firstNoteMs: number
): GhostAttempt {
  return alignGhostToFirstNote(attempt, firstNoteMs);
}
