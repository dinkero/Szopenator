/**
 * The boss health bar, and the phase pips beside it.
 *
 * The one bar on this screen, and there is deliberately no second one. The
 * player has no HP: the boss has HP and the phase has a clock, so a duel-style
 * pair of facing health bars would be describing a mechanic that does not exist.
 *
 * ## Arcade rules applied here
 *
 * The number is the typography. `heldPercent` is set large, tabular and
 * permanently on screen, in the display face — a cabinet reads its own state at
 * a glance from across a room, and a percentage rendered in body text would be a
 * dashboard readout instead.
 *
 * The bar drains in two layers. `--boss-hp` is the live figure and
 * `--boss-hp-drain` trails behind it on a slower transition, so a hit reads as a
 * visible chunk coming off rather than a number changing. Both animate
 * `transform` only, never `width`, because width triggers layout on a screen
 * that is simultaneously running a canvas lane at 60 fps.
 *
 * ## Phase pips
 *
 * Four states, and the fourth is the point: pending, live, cleared, and *held*.
 * `--phase-held` is the neutral amber of unfinished business rather than the red
 * of an error, because unspent HP is a progress fact. There is no state colour
 * for failure because there is no failure state.
 */

import type { BossPhase } from '../../core/battle/boss';
import type { PhaseProgress } from '../../core/battle/phase';

export interface BossHealthProps {
  readonly name: string;
  /** Boss HP remaining, 0–100. */
  readonly heldPercent: number;
  readonly phases: readonly BossPhase[];
  readonly phaseProgress: readonly PhaseProgress[];
  /** Index of the phase currently being played. */
  readonly activePhaseIndex: number;
}

/** The visual state of one phase pip. */
type PipState = 'pending' | 'live' | 'cleared' | 'held';

function pipStateFor(
  progress: PhaseProgress | undefined,
  index: number,
  activeIndex: number
): PipState {
  if (progress?.outcome === 'cleared') return 'cleared';
  if (progress?.outcome === 'held') return 'held';
  return index === activeIndex ? 'live' : 'pending';
}

/** Plain-language name for a pip state, for the accessible label. */
const PIP_LABEL: Readonly<Record<PipState, string>> = {
  pending: 'still to come',
  live: 'in progress',
  cleared: 'cleared',
  // Never "failed": the phase ran out of clock with HP left, which is a fact
  // about the fight rather than a judgement of the player.
  held: 'held',
};

export function BossHealth({
  name,
  heldPercent,
  phases,
  phaseProgress,
  activePhaseIndex,
}: BossHealthProps): React.JSX.Element {
  // Clamped here rather than trusted, so a rounding error upstream cannot push
  // the fill outside its track.
  const held = Math.min(100, Math.max(0, heldPercent));

  return (
    <section className="boss-health" aria-label={`${name} health`}>
      <header className="boss-health-head">
        <h2 className="boss-name">{name}</h2>
        <p className="boss-hp-figure">
          {/*
            The number, and then the word for it. Read together as "held at 62%",
            which is the phrasing the diagnosis card uses — the player should not
            have to learn two vocabularies for one fact.
          */}
          <span className="boss-hp-value">{held}</span>
          <span className="boss-hp-unit">%</span>
          <span className="boss-hp-caption">still standing</span>
        </p>
      </header>

      {/*
        `scaleX` on a wrapper rather than `width`, so the drain is a compositor
        transform and costs no layout while the lane is drawing.
      */}
      <div
        className="boss-hp-track"
        role="meter"
        aria-valuenow={held}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${name} health remaining`}
      >
        <div className="boss-hp-drain" style={{ transform: `scaleX(${held / 100})` }} />
        <div className="boss-hp-fill" style={{ transform: `scaleX(${held / 100})` }} />
      </div>

      <ol className="phase-pips" aria-label="Phases">
        {phases.map((phase, index) => {
          const state = pipStateFor(phaseProgress[index], index, activePhaseIndex);
          return (
            <li key={phase.index} className={`phase-pip pip-${state}`}>
              {/*
                The pip is a shape, so the name carries the meaning for anyone
                not reading colour. Component tests assert on this text.
              */}
              <span className="pip-mark" aria-hidden="true" />
              <span className="pip-name">{phase.name}</span>
              <span className="pip-state">{PIP_LABEL[state]}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
