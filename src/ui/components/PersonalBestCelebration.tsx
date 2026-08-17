/**
 * Full-screen celebration for a new personal best.
 *
 * The plan asks for the biggest moment in the loop to *feel* like one, and for
 * every celebration to be skippable. Both are load-bearing here:
 *
 *  - **Skippable, always.** Click anywhere, press any key, or wait — whichever
 *    comes first. A celebration you cannot dismiss stops being a reward the
 *    second time you see it.
 *  - **Nothing blocks input.** It dismisses itself on a timer as well, so a
 *    player who has already moved on to the keyboard is never trapped behind it.
 *
 * Copy is specific rather than generic: the actual improvement over the previous
 * best, and what it means. "NEW RECORD" alone wastes the most motivating moment
 * in the session.
 */

import { useEffect } from 'react';
import { motion } from 'framer-motion';

export interface PersonalBestCelebrationProps {
  readonly composite: number;
  /**
   * The best this run beat.
   *
   * Required, not nullable: a first pass sets a benchmark rather than breaking a
   * record, and the caller keeps the takeover for the moment there is genuinely
   * something to beat. That also matches the fanfare, which stays silent on a
   * first run.
   */
  readonly previousBest: number;
  readonly grade: string;
  readonly bpm: number;
  readonly onDismiss: () => void;
  /** How long before it dismisses itself, in milliseconds. */
  readonly autoDismissMs?: number;
}

/** Sparks in the burst. Enough to read as a burst, few enough to stay at 60fps. */
const SPARK_COUNT = 14;

export function PersonalBestCelebration({
  composite,
  previousBest,
  grade,
  bpm,
  onDismiss,
  autoDismissMs = 3200,
}: PersonalBestCelebrationProps): React.JSX.Element {
  // Any key dismisses, not just Escape: the player's hands are on a piano or a
  // computer keyboard, and hunting for the right key is the opposite of juice.
  useEffect(() => {
    const dismiss = (): void => {
      onDismiss();
    };

    window.addEventListener('keydown', dismiss);
    const timer = window.setTimeout(dismiss, autoDismissMs);

    return () => {
      window.removeEventListener('keydown', dismiss);
      window.clearTimeout(timer);
    };
  }, [onDismiss, autoDismissMs]);

  const delta = composite - previousBest;

  return (
    <motion.div
      className="pb-celebration"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={onDismiss}
      role="button"
      tabIndex={0}
      aria-label="New personal best. Press any key to continue."
      onKeyDown={onDismiss}
    >
      <div className="pb-celebration-sparks" aria-hidden="true">
        {Array.from({ length: SPARK_COUNT }, (_, i) => (
          <motion.span
            key={i}
            className="pb-spark"
            initial={{ opacity: 0, scale: 0.2, x: 0, y: 0 }}
            animate={{
              opacity: [0, 1, 0],
              scale: [0.2, 1, 0.6],
              // Radial burst, deterministic per index so it does not re-randomise
              // on every render.
              x: Math.cos((i / SPARK_COUNT) * Math.PI * 2) * 260,
              y: Math.sin((i / SPARK_COUNT) * Math.PI * 2) * 200,
            }}
            transition={{ duration: 1.1, delay: i * 0.02, ease: 'easeOut' }}
          />
        ))}
      </div>

      <motion.div
        className="pb-celebration-body"
        initial={{ scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 260, damping: 18 }}
      >
        <div className="pb-celebration-kicker">NEW PERSONAL BEST</div>
        <div className={`pb-celebration-grade grade-${grade}`}>{grade}</div>
        <div className="pb-celebration-score mono">{composite.toFixed(1)}</div>

        <p className="pb-celebration-line">
          Up {delta.toFixed(1)} on your old best at {bpm} bpm. This run is your new ghost.
        </p>

        <div className="pb-celebration-hint dim">Press any key to carry on</div>
      </motion.div>
    </motion.div>
  );
}
