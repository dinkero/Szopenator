/**
 * Live drill HUD: combo counter, judgement, evenness ribbon, accuracy, stems.
 *
 * Arranged as *cabinet furniture* rather than as a sidebar of widgets. The
 * operative arcade rule is that the numbers are enormous, tabular and
 * permanently on screen — they do not appear on a hit and fade out, they are
 * always there and they change. A counter that fades in is a notification; a
 * counter that is always lit is an instrument.
 *
 * The evenness ribbon is the most important thing here. Evenness of touch is the
 * central technical goal of the scale material, and the usual advice is to record
 * yourself and listen back for it. A live ribbon of per-note velocity dots turns
 * that into immediate feedback: a run of dots at the same height is even playing,
 * and a spike at a thumb-under crossing is visible the instant it happens.
 */

import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { LiveState } from '../../core/scoring/live';
import { liveAccuracy } from '../../core/scoring/live';
import type { TimingGrade } from '../../core/scoring/scoring';
import {
  nextStemThreshold,
  overdriveIntensity,
  tierForCombo,
  type StemName,
} from '../../audio/stems';

export interface ComboCounterProps {
  readonly combo: number;
  readonly maxCombo: number;
}

export function ComboCounter({ combo, maxCombo }: ComboCounterProps): React.JSX.Element {
  const tier = tierForCombo(combo);
  const next = nextStemThreshold(combo);
  const overdrive = overdriveIntensity(combo);

  /*
   * Publishes overdrive to the document.
   *
   * Wave 0 landed both halves of this channel — the `--combo-overdrive` token
   * and `overdriveIntensity` in `audio/stems` — but nothing ever wrote one to
   * the other, so the variable sat at 0 for every combo and the background's
   * whole above-100 escalation was dead code.
   *
   * `useDrillSession` is where its sibling `--combo-intensity` is written, and
   * that file is frozen for this round, so the write lands here instead: the
   * combo counter is the one component that already renders on every combo
   * change and has no other job. Written straight to the custom property rather
   * than through state for exactly the reason the session's own writer gives —
   * re-rendering the tree to move a glow costs frames the drill cannot spare.
   *
   * Set on the document element, not on this component, because the consumer is
   * the fixed full-screen background layer, which is not a descendant of the
   * HUD.
   */
  useEffect(() => {
    document.documentElement.style.setProperty('--combo-overdrive', overdrive.toFixed(3));
  }, [overdrive]);

  return (
    <div className="hud-combo">
      {/*
       * The label sits *above* the number, and stays put.
       *
       * On a cabinet the caption is printed furniture and only the digits move.
       * Putting the label underneath — as this did — makes the whole block shift
       * whenever the digit count changes, which is motion in the corner of the
       * player's eye for no information at all.
       */}
      <div className="combo-caption hud-label">combo</div>

      <div
        className={`combo-readout tier-${tier}`}
        style={{ '--overdrive': overdrive } as React.CSSProperties}
      >
        <AnimatePresence mode="popLayout">
          <motion.div
            key={combo}
            // Scaling the number on each hit gives the per-note visual response
            // the feel rules require, without a layout pass. Punched in rather
            // than faded: it starts oversized and settles, which is an impact.
            initial={{ scale: combo > 0 ? 1.4 : 1, opacity: 0.35 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 700, damping: 26 }}
            className="combo-value numeral"
          >
            {combo}
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="combo-meta">
        {maxCombo > 0 && (
          <span className="combo-best mono">
            best <strong>{maxCombo}</strong>
          </span>
        )}
        {next !== null && <span className="combo-next mono">{next - combo} to next layer</span>}
      </div>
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
export function EvennessRibbon({ velocities, limit = 48 }: EvennessRibbonProps): React.JSX.Element {
  const shown = velocities.slice(-limit);
  const mean = shown.length === 0 ? 0 : shown.reduce((sum, v) => sum + v, 0) / shown.length;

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

/**
 * Shows which music layers the combo has earned.
 *
 * Styled as a row of cabinet LEDs rather than as chips: each is a hard-edged
 * slot that is either dark or lit, because the fact being communicated is
 * genuinely binary and a chip with a subtle border change is not.
 */
export function StemIndicator({ combo }: StemIndicatorProps): React.JSX.Element {
  const tier = tierForCombo(combo);
  const names: StemName[] = ['hat', 'bass', 'arp', 'pad'];

  return (
    <div className="stem-indicator" aria-label="Music layers earned">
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
        <div className="stat-value numeral">{accuracy.toFixed(0)}%</div>
        <div className="stat-label hud-label">accuracy</div>
      </div>
      <div className="stat">
        <div className="stat-value numeral">
          {live.resolved}
          <span className="stat-of">/{totalNotes}</span>
        </div>
        <div className="stat-label hud-label">notes</div>
      </div>
      <div className="stat">
        <div className="stat-value numeral">{live.counts.perfect}</div>
        <div className="stat-label hud-label">perfect</div>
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
          className="count-off-digit numeral"
        >
          {beat}
        </motion.div>
      </AnimatePresence>
      <div className="count-off-label hud-label">
        {beat >= totalBeats ? 'here we go' : 'get ready'}
      </div>
    </div>
  );
}

/**
 * How a timing grade is announced over the lane.
 *
 * Short and all-caps, per the arcade rule — the word has to be legible in
 * peripheral vision, in under a sixteenth note, by someone whose eyes are on the
 * judgement line. Anything longer than one word cannot be.
 *
 * A miss reads "LATE" rather than "MISS", and that is a copy decision, not a
 * cosmetic one: hard rule 7 says the app coaches and never shames, and "LATE"
 * names what happened and implies the fix, where "MISS" is only a verdict.
 */
const JUDGEMENT_WORDS: Readonly<Record<TimingGrade, string>> = {
  perfect: 'PERFECT',
  great: 'GREAT',
  good: 'GOOD',
  miss: 'LATE',
};

export interface JudgementProps {
  /**
   * The most recent resolved note.
   *
   * Identity matters more than value: two consecutive PERFECTs must punch in
   * twice, not sit there looking identical, so the caller passes the hit object
   * itself and this keys the animation on a monotonic counter derived from it.
   */
  readonly grade: TimingGrade | null;
  /** Signed timing error in ms; negative is early. `null` for a missed note. */
  readonly deltaMs: number | null;
  /**
   * Changes whenever a new note resolves, even to the same grade.
   *
   * Supplied by the caller rather than derived here, because the only honest
   * source of "this is a *new* hit" is the hit list, and reconstructing it from
   * grade equality would silently swallow every repeat.
   */
  readonly sequence: number;
}

/**
 * The judgement, punched in over the lane.
 *
 * The one piece of the HUD that is deliberately *not* permanent furniture: it
 * appears at the moment of impact and leaves before the next note needs the
 * space. Everything about it is instant — a judgement that eases in has already
 * missed the event it was reporting on.
 *
 * Rendered `aria-hidden`, and that is the correct call rather than an omission.
 * It restates, at high frequency, information the accuracy and note counters
 * beside it already carry accessibly; announcing "PERFECT" to a screen reader
 * four times a second would make the drill screen unusable.
 */
export function Judgement({ grade, deltaMs, sequence }: JudgementProps): React.JSX.Element | null {
  /*
   * Cleared on a timer so the word leaves on its own.
   *
   * The timer is held in a ref and restarted per punch rather than being a
   * `key`-ed exit transition, because the interesting case is the *interrupted*
   * one: at sixteenth notes the next judgement arrives before this one has
   * finished, and it must replace it instantly rather than queue behind an exit.
   */
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = wrapperRef.current;
    if (node === null || grade === null) return;

    // Restarting a CSS animation needs the class removed, layout flushed, and
    // the class re-added. `offsetWidth` is the flush.
    node.classList.remove('judgement-live');
    void node.offsetWidth;
    node.classList.add('judgement-live');
  }, [sequence, grade]);

  if (grade === null) return null;

  return (
    <div className="judgement" aria-hidden="true">
      <div ref={wrapperRef} className={`judgement-word judge-${grade}`}>
        {JUDGEMENT_WORDS[grade]}
      </div>
      {/*
       * The signed error, small, under the word.
       *
       * This is the part that teaches. "GREAT" tells the player they were
       * inside a window; "-38 ms" tells them they were rushing, which is the
       * only one of the two they can act on.
       */}
      {deltaMs !== null && (
        <div className={`judgement-delta mono ${deltaMs < 0 ? 'delta-early' : 'delta-late'}`}>
          {deltaMs < 0 ? '−' : '+'}
          {Math.abs(deltaMs).toFixed(0)} ms
        </div>
      )}
    </div>
  );
}
