/**
 * Session history.
 *
 * One row per practice sitting, newest first, expandable to its individual
 * attempts. Grouping comes from `core/stats/sessions`, so "what counts as one
 * session" is a tested rule rather than a rendering accident.
 *
 * Attempts are labelled by key, hand and tempo using letter names. Where an
 * archived `.mid` was matched it is named, because the whole point of the archive
 * is that the player can open a run in their DAW and listen to it — the practice
 * material's own advice for evenness.
 */

import { useState } from 'react';
import {
  parseCellCoordinates,
  type PracticeSession,
  type SessionAttemptView,
} from '../../core/stats';
import { keyContext, keyLabel } from '../../core/theory/scale';
import { scaleTypeFor } from '../../data/drills';

export interface SessionHistoryProps {
  readonly sessions: readonly PracticeSession[];
  /** Recordings with no matching logged attempt. Listed so they are not lost. */
  readonly orphanedRecordingCount?: number;
}

export function SessionHistory({
  sessions,
  orphanedRecordingCount = 0,
}: SessionHistoryProps): React.JSX.Element {
  const [expanded, setExpanded] = useState<string | null>(sessions[0]?.id ?? null);

  if (sessions.length === 0) {
    return (
      <p className="dim">
        Your sessions will show up here — every attempt, with the run that scored best.
      </p>
    );
  }

  return (
    <div className="session-history">
      {sessions.map((session) => (
        <SessionRow
          key={session.id}
          session={session}
          expanded={expanded === session.id}
          onToggle={() => {
            setExpanded((current) => (current === session.id ? null : session.id));
          }}
        />
      ))}

      {orphanedRecordingCount > 0 && (
        <p className="dim session-orphans">
          {orphanedRecordingCount} older {orphanedRecordingCount === 1 ? 'recording' : 'recordings'}{' '}
          {orphanedRecordingCount === 1 ? 'sits' : 'sit'} in your MIDI archive from before this log
          began. Still openable in your DAW.
        </p>
      )}
    </div>
  );
}

interface SessionRowProps {
  readonly session: PracticeSession;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

function SessionRow({ session, expanded, onToggle }: SessionRowProps): React.JSX.Element {
  return (
    <div className={`session-row ${expanded ? 'session-expanded' : ''}`}>
      <button type="button" className="session-summary" onClick={onToggle} aria-expanded={expanded}>
        <span className="session-day">{session.dayLabel}</span>

        <span className={`session-grade grade-${session.bestGrade}`}>{session.bestGrade}</span>

        <span className="session-meta dim">
          {session.attemptCount} {session.attemptCount === 1 ? 'attempt' : 'attempts'}
          {session.durationMinutes >= 1 && ` · ${Math.round(session.durationMinutes)} min`}
          {session.cellCount > 1 && ` · ${session.cellCount} drills`}
        </span>

        <span className="session-score mono">{session.bestComposite.toFixed(1)}</span>
        <span className="session-xp mono dim">+{session.totalXp} XP</span>
        <span className="session-chevron dim" aria-hidden="true">
          {expanded ? '▾' : '▸'}
        </span>
      </button>

      {expanded && (
        <ol className="session-attempts">
          {session.attempts.map((attempt, index) => (
            <AttemptRow key={`${attempt.at}-${index}`} attempt={attempt} />
          ))}
        </ol>
      )}
    </div>
  );
}

function AttemptRow({ attempt }: { attempt: SessionAttemptView }): React.JSX.Element {
  return (
    <li className="session-attempt">
      <span className="attempt-label">{describeCell(attempt.cellId)}</span>
      <span className="attempt-bpm mono dim">{attempt.bpm} bpm</span>
      <span className={`attempt-grade grade-${attempt.grade}`}>{attempt.grade}</span>
      <span className="attempt-score mono">{attempt.composite.toFixed(1)}</span>
      <span className="attempt-detail dim mono">
        acc {attempt.accuracy.toFixed(0)} · even {attempt.evenness.toFixed(0)}
      </span>
      {attempt.archiveFile !== null && (
        <span className="attempt-archive dim" title={attempt.archiveFile}>
          .mid saved
        </span>
      )}
    </li>
  );
}

/**
 * Human label for a cell id: key, scale, hand.
 *
 * The name comes through `keyContext`, so the spelling is correct for the key —
 * `Bb`, never `A#` — and the scale word comes from the same context, so a blues
 * attempt reads `Eb blues` rather than being silently relabelled as a major
 * scale it was not. The scale is recovered from the cell id's *drill* segment,
 * which is exactly why the blues drill has an id of its own instead of a fourth
 * segment: three parts still parse, and three parts still fully identify what
 * was played.
 *
 * An unparseable id falls back to the raw string rather than to a fabricated key,
 * which would misreport what the player practised.
 */
function describeCell(cellId: string): string {
  const coordinates = parseCellCoordinates(cellId);
  if (coordinates === null) return cellId;

  const scale = keyLabel(keyContext(coordinates.tonic, scaleTypeFor(coordinates.drillId)));
  const hand = coordinates.hand === 'right' ? 'RH' : 'LH';
  return `${scale} · ${hand}`;
}
