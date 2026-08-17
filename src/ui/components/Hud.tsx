/**
 * Live drill HUD: combo counter, evenness ribbon, accuracy and stem indicator.
 *
 * The evenness ribbon is the most important thing here. Evenness of touch is the
 * central technical goal of the scale material, and the usual advice is to record
 * yourself and listen back for it. A live ribbon of per-note velocity dots turns
 * that into immediate feedback: a run of dots at the same height is even playing,
 * and a spike at a thumb-under crossing is visible the instant it happens.
 */

import { AnimatePresence, motion } from 'framer-motion';
import type { LiveState } from '../../core/scoring/live';
import { liveAccuracy } from '../../core/scoring/live';
import { nextStemThreshold, tierForCombo, type StemName } from '../../audio/stems';

export interface ComboCounterProps {
  readonly combo: number;
  readonly maxCombo: number;
}

export function ComboCounter({ combo, maxCombo }: ComboCounterProps): React.JSX.Element {
  const tier = tierForCombo(combo);
  const next = nextStemThreshold(combo);

  return (
    <div className="hud-combo">
      <AnimatePresence mode="popLayout">
        <motion.div
          key={combo}
          // Scaling the number on each hit gives the per-note visual response
          // the feel rules require, without a layout pass.
          initial={{ scale: combo > 0 ? 1.35 : 1, opacity: 0.4 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 700, damping: 26 }}
          className={`combo-value tier-${tier}`}
        >
          {combo}
        </motion.div>
      </AnimatePresence>
      <div className="combo-label">
        combo
        {maxCombo > 0 && <span className="combo-best"> · best {maxCombo}</span>}
      </div>
      {next !== null && (
        <div className="combo-next">
          {next - combo} more for the next layer
        </div>
      )}
    </div>
  );
}

export interface EvennessRibbonProps {
  /** Per-note velocities in play order. */
  readonly velocities: readonly number[];
  /** How many dots to show. Older ones scroll off. */
  readonly limit?: number;
}

/**
 * The evenness ribbon: one dot per note, height mapped to velocity.
 *
 * The mean line is drawn so unevenness reads as deviation from it rather than
 * as an abstract number. A perfectly even run is a flat row of dots on the line.
 */
export function EvennessRibbon({
  velocities,
  limit = 48,
}: EvennessRibbonProps): React.JSX.Element {
  const shown = velocities.slice(-limit);
  const mean =
    shown.length === 0 ? 0 : shown.reduce((sum, v) => sum + v, 0) / shown.length;

  return (
    <div className="evenness-ribbon" aria-label="Evenness of touch">
      <div className="ribbon-mean" style={{ bottom: `${(mean / 127) * 100}%` }} />
      {shown.map((velocity, index) => {
        // Deviation from the mean drives the colour: the further from the
        // average weight, the more it stands out.
        const deviation = mean === 0 ? 0 : Math.abs(velocity - mean) / mean;
        const even = deviation < 0.12;

        return (
          <motion.div
            key={`${index}-${velocity}`}
            className={`ribbon-dot ${even ? 'dot-even' : 'dot-uneven'}`}
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.12 }}
            style={{
              left: `${(index / Math.max(1, limit - 1)) * 100}%`,
              bottom: `${(velocity / 127) * 100}%`,
            }}
          />
        );
      })}
      {shown.length === 0 && <div className="ribbon-empty">Evenness of touch</div>}
    </div>
  );
}

export interface StemIndicatorProps {
  readonly combo: number;
}

const STEM_LABELS: Readonly<Record<StemName, string>> = {
  hat: 'HAT',
  bass: 'BASS',
  arp: 'ARP',
  pad: 'PAD',
};

/** Shows which music layers the combo has earned. */
export function StemIndicator({ combo }: StemIndicatorProps): React.JSX.Element {
  const tier = tierForCombo(combo);
  const names: StemName[] = ['hat', 'bass', 'arp', 'pad'];

  return (
    <div className="stem-indicator">
      {names.map((name, index) => (
        <div key={name} className={`stem-pip ${index < tier ? 'stem-on' : ''}`}>
          {STEM_LABELS[name]}
        </div>
      ))}
    </div>
  );
}

export interface LiveStatsProps {
  readonly live: LiveState;
  readonly totalNotes: number;
}

export function LiveStats({ live, totalNotes }: LiveStatsProps): React.JSX.Element {
  const accuracy = liveAccuracy(live);

  return (
    <div className="live-stats">
      <div className="stat">
        <div className="stat-value mono">{accuracy.toFixed(0)}%</div>
        <div className="stat-label">accuracy</div>
      </div>
      <div className="stat">
        <div className="stat-value mono">
          {live.resolved}/{totalNotes}
        </div>
        <div className="stat-label">notes</div>
      </div>
      <div className="stat">
        <div className="stat-value mono">{live.counts.perfect}</div>
        <div className="stat-label">perfect</div>
      </div>
    </div>
  );
}

export interface CountOffProps {
  readonly beat: number;
  readonly totalBeats: number;
}

/** Full-screen count-off digits. */
export function CountOff({ beat, totalBeats }: CountOffProps): React.JSX.Element | null {
  if (beat <= 0) return null;

  return (
    <div className="count-off">
      <AnimatePresence mode="popLayout">
        <motion.div
          key={beat}
          initial={{ scale: 1.8, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.6, opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="count-off-digit"
        >
          {beat}
        </motion.div>
      </AnimatePresence>
      <div className="count-off-label">
        {beat >= totalBeats ? 'here we go' : 'get ready'}
      </div>
    </div>
  );
}
