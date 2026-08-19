/**
 * End-of-attempt results card.
 *
 * Four things earn their space here: the grade, *why* the grade (timing
 * histogram and evenness bar), what changed (PB comparison and XP breakdown),
 * and what to do next (the coaching line).
 *
 * The XP breakdown is itemised rather than shown as a single total because the
 * end of an attempt is the most motivating moment in the loop, and an opaque
 * number wastes it.
 *
 * Copy rules apply throughout: encouraging, specific, challenge-framed. Nothing
 * here says "wrong", and a weak pass is never shamed.
 */

import { motion } from 'framer-motion';
import type { DrillResult, TimingGrade } from '../../core/scoring/scoring';
import { TIMING_WINDOWS } from '../../core/scoring/scoring';
import type { XpBreakdown } from '../../core/progression/xp';
import type { DrillInstance, TempoBackOff } from '../../data/drills';
import type { DrillOutcome } from '../../game/useDrillSession';

export interface ResultsCardProps {
  readonly outcome: DrillOutcome;
  readonly bpm: number;
  /**
   * Whether the drill just played had a prescribed fingering.
   *
   * The disclaimer has to differ, and not cosmetically. On a major scale the
   * honest line is "fingering is displayed but never scored — trust the pattern".
   * On a shape with no fingering tables, telling the player to trust a prescribed
   * pattern would point at one that does not exist. Defaults to `true`, which is
   * what every drill with a fingering means and what the only caller meant before
   * a second shape existed.
   */
  readonly hasPrescribedFingering?: boolean;
  readonly onRetry: () => void;
  readonly onExit: () => void;
  /**
   * Suggested easier instance after a weak pass, from `suggestTempoBackOff`.
   * Optional: the card is fully functional without it, and renders no offer
   * unless both this and `onBackOff` are supplied.
   */
  readonly backOff?: TempoBackOff | null;
  /** Takes the offer, starting the drill again one rung down the ladder. */
  readonly onBackOff?: (instance: DrillInstance) => void;
}

const GRADE_ORDER: readonly TimingGrade[] = ['perfect', 'great', 'good', 'miss'];

const GRADE_LABELS: Readonly<Record<TimingGrade, string>> = {
  perfect: 'Perfect',
  great: 'Great',
  good: 'Good',
  miss: 'Missed',
};

export function ResultsCard({
  outcome,
  bpm,
  hasPrescribedFingering = true,
  onRetry,
  onExit,
  backOff = null,
  onBackOff,
}: ResultsCardProps): React.JSX.Element {
  const { result, xp } = outcome;

  // Inert unless the screen both computed an offer and can act on it.
  const offer = backOff !== null && onBackOff !== undefined ? backOff : null;

  return (
    <motion.div
      className="results-card panel"
      initial={{ opacity: 0, y: 30, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 260, damping: 26 }}
    >
      <header className="results-header">
        <motion.div
          className={`results-grade grade-${result.grade}`}
          initial={{ scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ delay: 0.1, type: 'spring', stiffness: 300, damping: 18 }}
        >
          {result.grade}
        </motion.div>
        <div className="results-headline">
          <div className="results-composite mono">{result.composite.toFixed(1)}</div>
          <div className="dim">composite score</div>
          {outcome.isPersonalBest && (
            <motion.div
              className="pb-badge"
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ delay: 0.35, type: 'spring', stiffness: 400, damping: 14 }}
            >
              NEW PERSONAL BEST
            </motion.div>
          )}
        </div>
      </header>

      {/* The coaching line sits directly under the grade: it is the most
          actionable thing on the card. */}
      <p className="coaching">{outcome.coaching}</p>

      {/* The back-off offer sits with the coaching line and is styled from
          existing primitives, so it reads as part of the same advice. */}
      {offer !== null && (
        <motion.section
          className="coaching back-off-offer"
          aria-label="Tempo back-off"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.25, duration: 0.25 }}
        >
          <div className="back-off-message">{offer.message}</div>
          <div className="results-note dim">{offer.instance.label}</div>
          <div className="button-row">
            <button
              type="button"
              className="primary"
              onClick={() => {
                onBackOff?.(offer.instance);
              }}
            >
              {offer.actionLabel}
            </button>
          </div>
        </motion.section>
      )}

      <div className="results-grid">
        <section className="results-section">
          <h3>Timing</h3>
          <TimingHistogram result={result} />
          <div className="results-note dim">
            {result.meanDeltaMs < 0
              ? `On average ${Math.abs(result.meanDeltaMs).toFixed(0)} ms ahead of the click.`
              : `On average ${result.meanDeltaMs.toFixed(0)} ms behind the click.`}
          </div>
        </section>

        <section className="results-section">
          <h3>Evenness</h3>
          <MeterBar value={result.evenness.score} />
          <div className="results-note dim">
            Touch and pulse consistency. Aim for every note at the same weight.
          </div>
        </section>

        <section className="results-section">
          <h3>Accuracy</h3>
          <MeterBar value={result.accuracy} />
          <div className="results-note dim">
            {result.ghostCount === 0
              ? 'No extra notes — clean.'
              : `${result.ghostCount} extra ${result.ghostCount === 1 ? 'note' : 'notes'} along the way.`}
          </div>
        </section>

        <section className="results-section">
          <h3>Best run</h3>
          <div className="big-number mono">{result.maxCombo}</div>
          <div className="results-note dim">consecutive notes</div>
        </section>
      </div>

      {outcome.certifiesMastery ? (
        <PersonalBestComparison outcome={outcome} />
      ) : (
        /* Practice-only drills — the chunk drill — cannot set a star or a
           personal best, and the card says so rather than showing a comparison
           against a record this pass was never eligible for. Framed as what the
           practice is for, not as a withheld reward. */
        <div className="pb-comparison">
          <span className="dim">
            Practice run — it counts as time at the keyboard, and leaves your scale&apos;s star and
            best run to the full scale.
          </span>
        </div>
      )}
      <XpBreakdownPanel xp={xp} leveledUp={outcome.leveledUp} newLevel={outcome.newLevel} />

      {outcome.archivedFile !== null && (
        <p className="archive-note dim">
          Saved to your MIDI archive as {outcome.archivedFile} — open it in your DAW to hear
          this back.
        </p>
      )}

      <footer className="results-actions">
        <button type="button" onClick={onRetry}>
          Run it again
        </button>
        <button type="button" onClick={onExit}>
          Done
        </button>
      </footer>

      <p className="fingering-disclaimer dim">
        {hasPrescribedFingering ? (
          <>
            Finger numbers are guidance. MIDI cannot see which finger you used, so fingering is
            never scored — at {bpm} bpm, trust the prescribed pattern.
          </>
        ) : (
          <>
            No fingering was prescribed for this shape, and none was scored — MIDI cannot see which
            finger you used either way. At {bpm} bpm, the evenness score is the honest read on how
            well the hand is moving.
          </>
        )}
      </p>
    </motion.div>
  );
}

function TimingHistogram({ result }: { result: DrillResult }): React.JSX.Element {
  const total = Math.max(1, result.expectedNoteCount);

  return (
    <div className="histogram">
      {GRADE_ORDER.map((grade) => {
        const count = result.counts[grade];
        const share = (count / total) * 100;
        const window =
          grade === 'miss'
            ? `over ${TIMING_WINDOWS.good} ms`
            : `within ${TIMING_WINDOWS[grade]} ms`;

        return (
          <div key={grade} className="histogram-row">
            <div className="histogram-label">{GRADE_LABELS[grade]}</div>
            <div className="histogram-track">
              <motion.div
                className={`histogram-bar bar-${grade}`}
                initial={{ width: 0 }}
                animate={{ width: `${share}%` }}
                transition={{ duration: 0.5, ease: 'easeOut' }}
              />
            </div>
            <div className="histogram-count mono">{count}</div>
            <div className="histogram-window dim">{window}</div>
          </div>
        );
      })}
    </div>
  );
}

function MeterBar({ value }: { value: number }): React.JSX.Element {
  return (
    <div className="meter">
      <motion.div
        className="meter-fill"
        initial={{ width: 0 }}
        animate={{ width: `${Math.max(0, Math.min(100, value))}%` }}
        transition={{ duration: 0.6, ease: 'easeOut' }}
      />
      <span className="meter-value mono">{value.toFixed(0)}</span>
    </div>
  );
}

function PersonalBestComparison({ outcome }: { outcome: DrillOutcome }): React.JSX.Element {
  if (outcome.previousBest === null) {
    return (
      <div className="pb-comparison">
        <span className="dim">First run of this one. That is your benchmark set.</span>
      </div>
    );
  }

  const delta = outcome.result.composite - outcome.previousBest;

  return (
    <div className="pb-comparison">
      <span className="dim">Previous best</span>
      <span className="mono">{outcome.previousBest.toFixed(1)}</span>
      <span className={delta >= 0 ? 'delta-up' : 'delta-down'}>
        {delta >= 0 ? '+' : ''}
        {delta.toFixed(1)}
      </span>
      {/* Even a lower score is framed as information, never as failure. */}
      <span className="dim">
        {delta >= 0 ? 'Moving up.' : 'Off your best — worth another pass.'}
      </span>
    </div>
  );
}

function XpBreakdownPanel({
  xp,
  leveledUp,
  newLevel,
}: {
  xp: XpBreakdown;
  leveledUp: boolean;
  newLevel: number;
}): React.JSX.Element {
  const rows: { label: string; value: string }[] = [
    { label: 'Base', value: String(xp.base) },
    { label: 'Difficulty', value: `×${xp.difficultyMultiplier.toFixed(2)}` },
    { label: 'Performance', value: `×${xp.performanceFactor.toFixed(2)}` },
    { label: 'Combo', value: `×${xp.comboBonus.toFixed(2)}` },
    { label: 'Streak', value: `×${xp.streakMultiplier.toFixed(2)}` },
  ];

  if (xp.dailyChallengeBonus !== 1) {
    rows.push({ label: 'Daily challenge', value: `×${xp.dailyChallengeBonus.toFixed(2)}` });
  }

  return (
    <section className="xp-breakdown">
      <h3>XP</h3>
      <div className="xp-rows">
        {rows.map((row) => (
          <div key={row.label} className="xp-row">
            <span className="dim">{row.label}</span>
            <span className="mono">{row.value}</span>
          </div>
        ))}
        <div className="xp-row xp-total">
          <span>Total</span>
          <motion.span
            className="mono"
            initial={{ scale: 1.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ delay: 0.2 }}
          >
            +{xp.total}
          </motion.span>
        </div>
      </div>
      {leveledUp && (
        <motion.div
          className="level-up"
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ delay: 0.4, type: 'spring', stiffness: 300, damping: 16 }}
        >
          LEVEL {newLevel}
        </motion.div>
      )}
    </section>
  );
}
