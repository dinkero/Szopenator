/**
 * Stats: practice calendar, per-key progress, session history.
 *
 * The screen holds no aggregation logic. `buildStatsOverview` produces every
 * number from the profile plus the archive index, and this file maps over the
 * result — which is what lets a calendar off-by-one be a unit-test failure
 * instead of something noticed on the 1st of a month.
 *
 * Two degradation paths matter here and both are exercised by tests:
 *
 *  - **No preload bridge.** Under plain `vite` or in jsdom there is no
 *    `window.szopenator`, so `listRecordings` is unavailable. The screen renders
 *    without archive pairing rather than crashing.
 *  - **No history.** A brand-new player sees an empty calendar and twelve empty
 *    key rows, framed as an invitation. That is the point of showing the gaps.
 *
 * No staff notation anywhere: letter names, plain numbers, a piano-roll-flavoured
 * bar and a line chart. And nothing here reports on fingering, because MIDI
 * cannot see which finger played a key.
 */

import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  buildStatsOverview,
  overviewHeadline,
  type ArchiveEntry,
  type CellHand,
} from '../../core/stats';
import { todayKey, useProfileStore } from '../../game/profileStore';
import { CalendarHeatmap } from '../components/CalendarHeatmap';
import { KeyProgressChart } from '../components/KeyProgressChart';
import { Sparkline } from '../components/Sparkline';
import { SessionHistory } from '../components/SessionHistory';
import '../theme/stats.css';

export interface StatsProps {
  readonly onBack: () => void;
}

type HandFilter = 'both' | CellHand;

/** Windows offered for the calendar. Kept short so the grid never needs scrolling. */
const WINDOWS: readonly { readonly label: string; readonly days: number }[] = [
  { label: '4 weeks', days: 28 },
  { label: '3 months', days: 98 },
  { label: '6 months', days: 182 },
  { label: 'Year', days: 364 },
];

export function Stats({ onBack }: StatsProps): React.JSX.Element {
  const profile = useProfileStore((s) => s.profile);

  const [archive, setArchive] = useState<readonly ArchiveEntry[]>([]);
  const [windowDays, setWindowDays] = useState(98);
  const [hand, setHand] = useState<HandFilter>('both');

  const today = todayKey();

  /**
   * Loads the archive index if the bridge exists.
   *
   * Absent under plain `vite` and in tests, and a read failure is equally
   * survivable: the stats screen is still worth showing without the `.mid`
   * pairing, so failure leaves the list empty rather than blocking the screen.
   */
  useEffect(() => {
    const bridge = window.szopenator?.archive;
    if (bridge === undefined) return;

    // An AbortController rather than a boolean flag: `signal.aborted` is read
    // fresh each time, so a state update after unmount is genuinely skipped
    // instead of being narrowed away at compile time.
    const controller = new AbortController();

    void (async () => {
      try {
        const entries = await bridge.listRecordings();
        if (!controller.signal.aborted) setArchive(entries);
      } catch (error) {
        console.warn('Could not read the recording archive:', error);
      }
    })();

    return () => {
      controller.abort();
    };
  }, []);

  const overview = useMemo(
    () =>
      buildStatsOverview(profile, today, {
        archive,
        heatmapDays: windowDays,
        ...(hand === 'both' ? {} : { hand }),
      }),
    [profile, today, archive, windowDays, hand]
  );

  return (
    <motion.div
      className="screen stats"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
    >
      <header className="stats-header">
        <button type="button" className="ghost-button" onClick={onBack}>
          ← Back
        </button>
        <h1>Your practice</h1>
      </header>

      <p className="stats-headline">{overviewHeadline(overview)}</p>

      <section className="stats-figures">
        <Figure label="Days practised" value={String(overview.practiceDayCount)} />
        <Figure label="Attempts" value={String(overview.totalAttempts)} />
        <Figure
          label="Longest run"
          value={`${overview.longestPracticeRun} ${overview.longestPracticeRun === 1 ? 'day' : 'days'}`}
        />
        <Figure label="Level" value={String(overview.level.level)} />
        <Figure
          label="Keys played"
          value={`${overview.keyCoverage.touched} / ${overview.keyCoverage.total}`}
        />
        <Figure
          label="Best score"
          value={
            overview.history.bestComposite === null
              ? '—'
              : overview.history.bestComposite.toFixed(1)
          }
        />
      </section>

      <section className="panel stats-section">
        <header className="stats-section-head">
          <h2>Practice calendar</h2>
          <div className="stats-toggle-group">
            {WINDOWS.map((option) => (
              <button
                key={option.days}
                type="button"
                className={`chip ${windowDays === option.days ? 'chip-active' : ''}`}
                onClick={() => {
                  setWindowDays(option.days);
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </header>

        <CalendarHeatmap heatmap={overview.heatmap} />

        <div className="stats-row dim">
          <span>
            {overview.heatmapSummary.practisedDayCount} of{' '}
            {overview.heatmapSummary.windowDays} days
          </span>
          {overview.heatmapSummary.practisedDayCount > 0 && (
            <span className="mono">
              {overview.heatmapSummary.meanAttemptsPerActiveDay.toFixed(1)} attempts on a practice
              day
            </span>
          )}
        </div>

        {/* Coaching, never scolding: a thin week reads as an invitation. */}
        <p className="coaching">{overview.heatmapCoaching}</p>
      </section>

      <section className="panel stats-section">
        <header className="stats-section-head">
          <h2>Score over time</h2>
          <span className="dim">every logged attempt, oldest first</span>
        </header>

        <Sparkline
          values={overview.overallSeries}
          smoothed={overview.overallSmoothed}
          box={{ width: 100, height: 26, padding: 2 }}
          className="stats-overall-chart"
          ariaLabel="Composite score across all logged attempts"
          emptyMessage="One attempt and this line starts drawing itself."
        />

        {overview.overallTrend.confident && (
          <p className="dim">
            {overview.overallTrend.trend === 'up'
              ? `Up ${overview.overallTrend.change.toFixed(1)} points on your earlier runs. Time to push a tempo rung.`
              : overview.overallTrend.trend === 'down'
                ? `${Math.abs(overview.overallTrend.change).toFixed(1)} points off your earlier runs — back up a rung and let the touch even out.`
                : 'Holding steady. Pick a key that feels awkward and take it one rung faster.'}
          </p>
        )}
      </section>

      <section className="panel stats-section">
        <header className="stats-section-head">
          <h2>Progress by key</h2>
          <div className="stats-toggle-group">
            {(['both', 'right', 'left'] as const).map((option) => (
              <button
                key={option}
                type="button"
                className={`chip ${hand === option ? 'chip-active' : ''}`}
                onClick={() => {
                  setHand(option);
                }}
              >
                {option === 'both' ? 'Both hands' : option === 'right' ? 'Right' : 'Left'}
              </button>
            ))}
          </div>
        </header>

        <KeyProgressChart keys={overview.keys} />

        <p className="coaching">{overview.keyCoaching}</p>

        {overview.keyCoverage.stalest?.lastPractisedDay != null && (
          <p className="dim">
            Longest untouched: {overview.keyCoverage.stalest.keyName} major, last played{' '}
            {overview.keyCoverage.stalest.lastPractisedDay}.
          </p>
        )}
      </section>

      <section className="panel stats-section">
        <header className="stats-section-head">
          <h2>Session history</h2>
          {overview.history.meanAttemptsPerSession !== null && (
            <span className="dim mono">
              {overview.history.sessionCount} sessions ·{' '}
              {overview.history.meanAttemptsPerSession.toFixed(1)} attempts each
            </span>
          )}
        </header>

        <SessionHistory
          sessions={overview.sessions}
          orphanedRecordingCount={overview.orphanedRecordings.length}
        />
      </section>

      <p className="dim stats-footnote">
        Scores come from the recorded attempt, with your latency offset applied. Finger numbers are
        guidance only — MIDI cannot see which finger you used, so nothing here scores fingering.
      </p>
    </motion.div>
  );
}

function Figure({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="stats-figure panel">
      <div className="stats-figure-value mono">{value}</div>
      <div className="stats-figure-label dim">{label}</div>
    </div>
  );
}
