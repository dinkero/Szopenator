/**
 * Mastery grid: 12 keys × skills.
 *
 * The plan's requirements for this screen are specific, so they are worth
 * restating: cells fill bronze, silver and gold; incomplete cells glow faintly;
 * and it is **one tap from a cell into the exact drill that fills it**. That last
 * one is the whole point — a progress chart you cannot act on is a report card,
 * and this is supposed to be the map you navigate practice from.
 *
 * Keys are listed in circle-of-fifths order with letter names taken from the
 * key's own spelling preference, so a flat key reads `Bb` and never `A#`. There
 * is no staff notation here, as everywhere else in v1.
 *
 * Skills whose drills do not exist yet are shown as columns with a "coming
 * later" header and non-interactive cells, rather than being hidden. Hiding them
 * would make the grid look complete when it is not; making them clickable would
 * be a lie.
 */

import { useMemo } from 'react';
import { motion } from 'framer-motion';
import { circleOfFifths, keyContext, keyName } from '../../core/theory/scale';
import type { PitchClass } from '../../core/theory/pitch';
import {
  MASTERY_REQUIREMENTS,
  cellId,
  emptyCell,
  summariseMastery,
  type MasteryCell,
  type MasteryTier,
} from '../../core/progression/mastery';
import type { Hand } from '../../core/fingering/fingering';
import { SCALE_RUNNER_ID, makeInstance, suggestedBpm, type DrillInstance } from '../../data/drills';
import { unlockedKeys } from '../../data/skillTree';
import { useProfileStore } from '../../game/profileStore';

export interface MasteryGridScreenProps {
  readonly onBack: () => void;
  readonly onStartDrill: (instance: DrillInstance) => void;
}

const HANDS: readonly Hand[] = ['right', 'left'];

/**
 * Skill columns.
 *
 * Scale Runner is the only *certifying* drill, so it is the only column with real
 * cells. The rest are declared here so the grid shows the shape of the full
 * curriculum, each flagged `built: false` so the UI renders it as coming later
 * rather than as a dead button. Those flags stay honest by construction: a drill
 * gets a column only once it can fill one.
 *
 * The chunk drill is deliberately *absent* rather than present with `built: true`.
 * It is built and playable, but it awards no stars and has no cells of its own —
 * chunk work is attributed to the parent scale's cell, because it is practice
 * *for* that scale rather than a separate skill to collect. Giving it a column
 * would imply 24 cells that can never fill, which is exactly the kind of quiet
 * lie the `built` flag exists to prevent. It is reached from the skill tree,
 * where it belongs.
 */
interface SkillColumn {
  readonly drillId: string;
  readonly name: string;
  readonly built: boolean;
}

const SKILL_COLUMNS: readonly SkillColumn[] = [
  { drillId: SCALE_RUNNER_ID, name: 'Scale Runner', built: true },
  { drillId: 'chordQuest', name: 'Chord Quest', built: false },
  { drillId: 'inversionLadder', name: 'Inversion Ladder', built: false },
  { drillId: 'earEcho', name: 'Ear Echo', built: false },
  { drillId: 'bluesJam', name: 'Blues Jam', built: false },
  { drillId: 'hiltonMarathon', name: 'Tempo Marathon', built: false },
];

const TIER_LABELS: Readonly<Record<MasteryTier, string>> = {
  none: 'not yet',
  bronze: 'bronze',
  silver: 'silver',
  gold: 'gold',
};

export function MasteryGridScreen({
  onBack,
  onStartDrill,
}: MasteryGridScreenProps): React.JSX.Element {
  const profile = useProfileStore((s) => s.profile);

  const keys = useMemo(() => circleOfFifths(), []);
  const openKeys = useMemo(
    () => new Set(unlockedKeys(profile.unlockedNodeIds)),
    [profile.unlockedNodeIds]
  );

  // Summarised over the built drill only: counting cells for drills that do not
  // exist would report the player as further behind than they are.
  const scaleRunnerCells = useMemo(
    () =>
      keys.flatMap((tonic) =>
        HANDS.map((hand) => cellFor(profile.cells, SCALE_RUNNER_ID, tonic, hand))
      ),
    [keys, profile.cells]
  );
  const summary = useMemo(() => summariseMastery(scaleRunnerCells), [scaleRunnerCells]);

  return (
    <div className="screen mastery-screen">
      <header className="settings-header">
        <button type="button" className="ghost-button" onClick={onBack}>
          ← Back
        </button>
        <h1>Mastery grid</h1>
        <div className="mastery-totals dim mono">
          {summary.gold} gold · {summary.silver} silver · {summary.bronze} bronze · {summary.none}{' '}
          to go
        </div>
      </header>

      <p className="dim mastery-intro">
        Twelve keys down the side, skills across the top. Tap any Scale Runner cell to start exactly
        the drill that fills it — right hand and left hand are scored separately.
      </p>

      <div className="mastery-table-wrap">
        <table className="mastery-table">
          <thead>
            <tr>
              <th scope="col" className="mastery-key-head">
                Key
              </th>
              {SKILL_COLUMNS.map((column) => (
                <th key={column.drillId} scope="col" colSpan={2}>
                  <div className="mastery-skill-head">
                    <span>{column.name}</span>
                    {!column.built && <span className="tree-tag tag-later">Coming later</span>}
                  </div>
                </th>
              ))}
            </tr>
            <tr className="mastery-hand-row">
              <th scope="col" />
              {SKILL_COLUMNS.flatMap((column) =>
                HANDS.map((hand) => (
                  <th key={`${column.drillId}:${hand}`} scope="col" className="mastery-hand-head">
                    {hand === 'right' ? 'R' : 'L'}
                  </th>
                ))
              )}
            </tr>
          </thead>

          <tbody>
            {keys.map((tonic) => (
              <tr key={tonic}>
                <th scope="row" className="mastery-key-cell">
                  <span className="mastery-key-name">{keyName(keyContext(tonic, 'major'))}</span>
                  <span className="mastery-key-suffix dim"> major</span>
                  {!openKeys.has(tonic) && (
                    <span className="mastery-key-note dim"> · not in rotation yet</span>
                  )}
                </th>

                {SKILL_COLUMNS.flatMap((column) =>
                  HANDS.map((hand) => (
                    <GridCell
                      key={`${column.drillId}:${tonic}:${hand}`}
                      column={column}
                      tonic={tonic}
                      hand={hand}
                      cell={cellFor(profile.cells, column.drillId, tonic, hand)}
                      onStart={onStartDrill}
                    />
                  ))
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="panel mastery-legend">
        <h2>How the stars are earned</h2>
        <ul className="mastery-legend-list">
          <li>
            <span className="tier-swatch tier-bronze" aria-hidden="true" />
            <span>
              <strong>Bronze</strong> — grade {MASTERY_REQUIREMENTS.bronze.grade} or better at{' '}
              {MASTERY_REQUIREMENTS.bronze.maxBpm} bpm or under. Proof you can play it at all.
            </span>
          </li>
          <li>
            <span className="tier-swatch tier-silver" aria-hidden="true" />
            <span>
              <strong>Silver</strong> — grade {MASTERY_REQUIREMENTS.silver.grade} at{' '}
              {MASTERY_REQUIREMENTS.silver.minBpm} bpm or faster.
            </span>
          </li>
          <li>
            <span className="tier-swatch tier-gold" aria-hidden="true" />
            <span>
              <strong>Gold</strong> — grade {MASTERY_REQUIREMENTS.gold.grade} at{' '}
              {MASTERY_REQUIREMENTS.gold.bpm} bpm with evenness{' '}
              {MASTERY_REQUIREMENTS.gold.minEvenness} or above. Even touch, at tempo.
            </span>
          </li>
        </ul>
        <p className="dim">
          A faintly glowing cell is one worth a pass. Stars are never taken away once earned.
        </p>
      </section>
    </div>
  );
}

interface GridCellProps {
  readonly column: SkillColumn;
  readonly tonic: PitchClass;
  readonly hand: Hand;
  readonly cell: MasteryCell;
  readonly onStart: (instance: DrillInstance) => void;
}

function GridCell({ column, tonic, hand, cell, onStart }: GridCellProps): React.JSX.Element {
  const key = keyName(keyContext(tonic, 'major'));
  const handLabel = hand === 'right' ? 'right hand' : 'left hand';
  const tier = cell.tier;

  // Incomplete cells glow faintly, per the plan. Gold cells stop glowing: the
  // glow is an invitation, and there is nothing left to do there.
  const classes = ['mastery-cell', `tier-${tier}`, tier === 'gold' ? '' : 'mastery-cell-incomplete']
    .filter(Boolean)
    .join(' ');

  if (!column.built) {
    return (
      <td className="mastery-cell tier-unbuilt">
        <span className="mastery-cell-inner" title={`${column.name} arrives in a later build`}>
          ·
        </span>
      </td>
    );
  }

  const bpm = suggestedBpm(cell);
  const label =
    cell.attempts === 0
      ? `Start ${key} major, ${handLabel}, at ${bpm} bpm — first pass`
      : `Start ${key} major, ${handLabel}, at ${bpm} bpm — currently ${TIER_LABELS[tier]}`;

  return (
    <td className={classes}>
      <motion.button
        type="button"
        className="mastery-cell-button"
        aria-label={label}
        title={label}
        whileHover={{ scale: 1.12 }}
        whileTap={{ scale: 0.96 }}
        onClick={() => {
          // One tap from a cell straight into the drill that fills it.
          onStart(makeInstance({ tonic, hand, bpm, subdivision: 'quarter' }));
        }}
      >
        <span className="mastery-cell-star" aria-hidden="true">
          {tier === 'none' ? '' : '★'}
        </span>
      </motion.button>
    </td>
  );
}

/** The stored cell for a coordinate, or an empty one. */
function cellFor(
  cells: Readonly<Record<string, MasteryCell>>,
  drillId: string,
  tonic: PitchClass,
  hand: Hand
): MasteryCell {
  const id = cellId(drillId, tonic, hand);
  return cells[id] ?? emptyCell(id);
}

export { SKILL_COLUMNS };
