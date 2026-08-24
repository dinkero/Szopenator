/**
 * Phase progression: strikes in, HP off, weakness rotated.
 *
 * The state machine of a fight. It is a *reducer* — a pure function from state
 * and event to state — rather than an object with methods, because the fight
 * runs inside React and a reducer can be replayed, snapshotted and tested
 * without a clock. `useBattleSession` owns the clock and feeds this.
 *
 * ## The shape of the design decision
 *
 * The boss has HP; the phase has a clock. There is no player HP anywhere in this
 * module, and no state named or reachable that means "the player was defeated".
 * A phase ends one of two ways:
 *
 *  - **cleared** — its HP reached zero, and the fight moves on;
 *  - **held** — its strikes ran out with HP left.
 *
 * `held` is not a failure state. It is a progress fact carrying the number the
 * diagnosis card reports, and a fight in which every phase held still banks
 * every point of damage as XP. That is why `damageDealt` accumulates across the
 * whole fight regardless of outcome: the player always leaves with something
 * earned.
 *
 * ## Weakness rotation
 *
 * Within a phase the demanded chord advances on every strike, so a progression
 * phase asks for its chords in order and a single-chord phase asks for the same
 * shape repeatedly. Between phases the *kind* of demand changes. Both are what
 * stop one memorised voicing from clearing a fight, and both live here rather
 * than in the UI so they are testable without rendering anything.
 *
 * Pure: no clock, no I/O. Timestamps arrive as plain numbers.
 */

import type { MidiNote } from '../theory/pitch';
import { matchChordAttempt, type ChordMatch } from '../theory/chordMatch';
import type { Boss, BossPhase, PhaseChord } from './boss';
import { chordForStrike } from './boss';
import { damageForStrike, type DamageBreakdown } from './damage';

/** How a phase ended. There is deliberately no third, worse option. */
export type PhaseOutcome = 'cleared' | 'held';

export interface PhaseProgress {
  readonly phaseIndex: number;
  /** HP remaining in this phase. */
  readonly hp: number;
  /** Strikes resolved so far. */
  readonly strikesTaken: number;
  /** Damage dealt into this phase. Banks as XP either way. */
  readonly damageDealt: number;
  /** Strikes that were complete, tight and unpadded. */
  readonly cleanStrikes: number;
  /** Set once the phase is over; `null` while it is live. */
  readonly outcome: PhaseOutcome | null;
  /** Every resolved strike, for the diagnosis. */
  readonly strikes: readonly ResolvedStrike[];
}

export interface ResolvedStrike {
  /** Position within the phase, 0-based. */
  readonly index: number;
  /** The chord the phase asked for. */
  readonly chord: PhaseChord;
  readonly match: ChordMatch;
  readonly damage: DamageBreakdown;
  /** Spread between the first and last note played, in milliseconds. */
  readonly spreadMs: number;
  /** True when the player played nothing in this strike's window. */
  readonly silent: boolean;
}

export interface BattleProgress {
  readonly phases: readonly PhaseProgress[];
  /** Index of the live phase, or `phases.length` once the fight is over. */
  readonly activePhaseIndex: number;
  /** HP left across the whole boss. */
  readonly bossHp: number;
  /** Total damage dealt. The XP basis, regardless of outcome. */
  readonly damageDealt: number;
  readonly finished: boolean;
}

/** The opening state of a fight. */
export function initialProgress(boss: Boss): BattleProgress {
  return {
    phases: boss.phases.map((phase) => ({
      phaseIndex: phase.index,
      hp: phase.hp,
      strikesTaken: 0,
      damageDealt: 0,
      cleanStrikes: 0,
      outcome: null,
      strikes: [],
    })),
    activePhaseIndex: 0,
    bossHp: boss.totalHp,
    damageDealt: 0,
    finished: boss.phases.length === 0,
  };
}

/**
 * One attempt at the chord a phase is currently asking for.
 *
 * `notes` is what actually sounded; `onsetsMs` are their onsets on the attempt
 * clock. Two lists rather than a list of pairs because that is the shape the
 * input bus already produces, and reshaping it at the boundary would be work
 * done twice.
 */
export interface StrikeInput {
  readonly notes: readonly MidiNote[];
  readonly onsetsMs: readonly number[];
  /** Combo tier at the moment of the strike, from `tierForCombo`. */
  readonly comboTier: number;
}

/** Spread between the earliest and latest onset. Zero for one note or none. */
export function spreadOf(onsetsMs: readonly number[]): number {
  if (onsetsMs.length < 2) return 0;
  return Math.max(...onsetsMs) - Math.min(...onsetsMs);
}

/** The chord the fight is currently asking for, or `null` once it is over. */
export function currentChord(boss: Boss, progress: BattleProgress): PhaseChord | null {
  const phase = boss.phases[progress.activePhaseIndex];
  if (phase === undefined) return null;

  const phaseProgress = progress.phases[progress.activePhaseIndex];
  if (phaseProgress === undefined) return null;

  return chordForStrike(phase, phaseProgress.strikesTaken);
}

/** The live phase, or `null` once the fight is over. */
export function currentPhase(boss: Boss, progress: BattleProgress): BossPhase | null {
  return boss.phases[progress.activePhaseIndex] ?? null;
}

/**
 * Resolves one strike.
 *
 * Returns the new progress *and* the strike it produced, so a caller can drive
 * juice off the strike without having to diff two progress objects to work out
 * what just happened.
 *
 * Total: a strike against a finished fight is a no-op rather than an error,
 * because the clock and the input bus are independent and a note can genuinely
 * arrive a few milliseconds after the last phase closed.
 */
export function resolveStrike(
  boss: Boss,
  progress: BattleProgress,
  input: StrikeInput
): { readonly progress: BattleProgress; readonly strike: ResolvedStrike | null } {
  if (progress.finished) return { progress, strike: null };

  const phase = boss.phases[progress.activePhaseIndex];
  const phaseProgress = progress.phases[progress.activePhaseIndex];
  if (phase === undefined || phaseProgress === undefined) {
    return { progress: { ...progress, finished: true }, strike: null };
  }

  const chord = chordForStrike(phase, phaseProgress.strikesTaken);
  if (chord === null) return { progress, strike: null };

  const match = matchChordAttempt(input.notes, chord.spec);
  const spreadMs = spreadOf(input.onsetsMs);
  const silent = input.notes.length === 0;

  const damage = damageForStrike(
    { match, spreadMs, landed: !silent },
    input.comboTier
  );

  const strike: ResolvedStrike = {
    index: phaseProgress.strikesTaken,
    chord,
    match,
    damage,
    spreadMs,
    silent,
  };

  // Damage cannot overrun the phase: a huge hit on the last sliver of HP takes
  // the sliver, and the surplus is not carried into the next phase. Phases are
  // separate demands, and letting one bleed into the next would let a strong
  // opening quietly pay for a phase the player never actually played.
  const applied = Math.min(damage.amount, phaseProgress.hp);
  const hp = phaseProgress.hp - applied;
  const strikesTaken = phaseProgress.strikesTaken + 1;

  /*
   * Outcome, decided here and only here.
   *
   * HP first: a phase whose HP is gone is cleared even on its final strike, and
   * checking the strike budget first would report "held" for a phase the player
   * had just finished off. `held` is otherwise reached only by running out of
   * strikes, which is what "the phase has a clock" means in practice.
   */
  const outcome: PhaseOutcome | null =
    hp <= 0 ? 'cleared' : strikesTaken >= phase.strikes ? 'held' : null;

  const updatedPhase: PhaseProgress = {
    ...phaseProgress,
    hp,
    strikesTaken,
    damageDealt: phaseProgress.damageDealt + applied,
    cleanStrikes: phaseProgress.cleanStrikes + (damage.clean ? 1 : 0),
    outcome,
    strikes: [...phaseProgress.strikes, strike],
  };

  const phases = progress.phases.map((p, i) =>
    i === progress.activePhaseIndex ? updatedPhase : p
  );

  const activePhaseIndex =
    outcome === null ? progress.activePhaseIndex : progress.activePhaseIndex + 1;

  return {
    progress: {
      phases,
      activePhaseIndex,
      bossHp: Math.max(0, progress.bossHp - applied),
      damageDealt: progress.damageDealt + applied,
      finished: activePhaseIndex >= boss.phases.length,
    },
    strike,
  };
}

/**
 * Ends the fight early, marking every unresolved phase as held.
 *
 * Used when the player leaves mid-fight. "Held" is the honest reading — the boss
 * still has HP and the phase did not finish — and it keeps the damage already
 * dealt, which still banks. Walking away from a battle must not cost the player
 * the XP they earned before they did.
 */
export function concludeBattle(boss: Boss, progress: BattleProgress): BattleProgress {
  if (progress.finished) return progress;

  return {
    ...progress,
    phases: progress.phases.map((phase) =>
      phase.outcome === null ? { ...phase, outcome: 'held' as const } : phase
    ),
    activePhaseIndex: boss.phases.length,
    finished: true,
  };
}

/**
 * Share of the boss's HP still standing, 0–1.
 *
 * The number behind "held at 38%". Reported as *remaining* rather than as
 * damage done because that is what the player is looking at on the bar, and two
 * figures that are each other's complement invite exactly one off-by-one bug.
 */
export function heldFraction(boss: Boss, progress: BattleProgress): number {
  if (boss.totalHp <= 0) return 0;
  return Math.min(1, Math.max(0, progress.bossHp / boss.totalHp));
}

/** `heldFraction` as a whole percentage, for display. */
export function heldPercent(boss: Boss, progress: BattleProgress): number {
  return Math.round(heldFraction(boss, progress) * 100);
}

/** True when the boss ran out of HP entirely. */
export function bossFell(progress: BattleProgress): boolean {
  return progress.bossHp <= 0;
}
