/**
 * Mastery stars and the weakness-targeting scheduler.
 *
 * The mastery grid is the game's map: cells of (key × drill × hand config) fill
 * bronze, silver and gold. The scheduler picks what to practise next by combining
 * staleness with weakness, which implements two pieces of practice advice at
 * once — work at the edge of your ability, and rotate keys so you never get
 * trapped in the comfortable ones.
 */

import type { Grade } from '../scoring/scoring';
import { gradeAtLeast } from './xp';
import type { DayKey } from './streak';
import { daysBetween } from './streak';

export type MasteryTier = 'none' | 'bronze' | 'silver' | 'gold';

/** Star thresholds. Gold demands both top tempo and genuine evenness. */
export const MASTERY_REQUIREMENTS = {
  bronze: { grade: 'B' as Grade, maxBpm: 80 },
  silver: { grade: 'A' as Grade, minBpm: 100 },
  gold: { grade: 'S' as Grade, bpm: 120, minEvenness: 85 },
} as const;

export interface AttemptSummary {
  readonly grade: Grade;
  readonly bpm: number;
  readonly composite: number;
  readonly evenness: number;
}

/**
 * Tier earned by a single attempt.
 *
 * Checked highest-first so a gold-worthy pass is not reported as bronze. Bronze
 * requires a slow-tempo pass specifically, because its purpose is to certify
 * "you can play this at all" rather than "you played it fast".
 */
export function tierForAttempt(attempt: AttemptSummary): MasteryTier {
  const { bronze, silver, gold } = MASTERY_REQUIREMENTS;

  if (
    attempt.bpm >= gold.bpm &&
    gradeAtLeast(attempt.grade, gold.grade) &&
    attempt.evenness >= gold.minEvenness
  ) {
    return 'gold';
  }
  if (attempt.bpm >= silver.minBpm && gradeAtLeast(attempt.grade, silver.grade)) {
    return 'silver';
  }
  if (attempt.bpm <= bronze.maxBpm && gradeAtLeast(attempt.grade, bronze.grade)) {
    return 'bronze';
  }
  // A B-grade at a middling tempo still certifies the bronze competence.
  if (gradeAtLeast(attempt.grade, bronze.grade)) {
    return 'bronze';
  }
  return 'none';
}

const TIER_RANK: Readonly<Record<MasteryTier, number>> = {
  none: 0,
  bronze: 1,
  silver: 2,
  gold: 3,
};

/** True when `candidate` outranks `current`. */
export function isTierUpgrade(current: MasteryTier, candidate: MasteryTier): boolean {
  return TIER_RANK[candidate] > TIER_RANK[current];
}

/** Highest of two tiers. Mastery is never lost once earned. */
export function bestTier(a: MasteryTier, b: MasteryTier): MasteryTier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

export interface MasteryCell {
  /** Stable identifier, e.g. `scaleRunner:0:right`. */
  readonly id: string;
  readonly tier: MasteryTier;
  /** Rolling mean composite over recent attempts, 0–100. */
  readonly meanComposite: number;
  readonly attempts: number;
  readonly lastPracticedDay: DayKey | null;
  /** Best bpm at which this cell has been passed at grade B or better. */
  readonly bestBpm: number;
}

export function emptyCell(id: string): MasteryCell {
  return {
    id,
    tier: 'none',
    meanComposite: 0,
    attempts: 0,
    lastPracticedDay: null,
    bestBpm: 0,
  };
}

/** Weight of the newest attempt in the rolling mean. */
export const ROLLING_MEAN_ALPHA = 0.3;

/**
 * Folds an attempt into a cell.
 *
 * The mean is exponentially weighted rather than a true average, so recent form
 * dominates: a player who has genuinely improved should not be scheduled as weak
 * forever because of attempts from a month ago. The first attempt seeds the mean
 * directly instead of being blended with a meaningless zero.
 */
export function recordAttempt(
  cell: MasteryCell,
  attempt: AttemptSummary,
  day: DayKey
): MasteryCell {
  const tier = bestTier(cell.tier, tierForAttempt(attempt));

  const meanComposite =
    cell.attempts === 0
      ? attempt.composite
      : cell.meanComposite * (1 - ROLLING_MEAN_ALPHA) + attempt.composite * ROLLING_MEAN_ALPHA;

  const passed = gradeAtLeast(attempt.grade, MASTERY_REQUIREMENTS.bronze.grade);

  return {
    id: cell.id,
    tier,
    meanComposite,
    attempts: cell.attempts + 1,
    lastPracticedDay: day,
    bestBpm: passed ? Math.max(cell.bestBpm, attempt.bpm) : cell.bestBpm,
  };
}

/** Staleness cap, so a cell untouched for a year does not dwarf everything else. */
export const MAX_STALENESS_DAYS = 30;

/**
 * Staleness of a cell in days, capped.
 *
 * A never-practised cell is treated as maximally stale so new material surfaces
 * promptly instead of waiting behind cells the player has at least seen.
 */
export function stalenessDays(cell: MasteryCell, today: DayKey): number {
  if (cell.lastPracticedDay === null) return MAX_STALENESS_DAYS;
  const gap = daysBetween(cell.lastPracticedDay, today);
  return Math.min(Math.max(gap, 0), MAX_STALENESS_DAYS);
}

/**
 * Priority score for scheduling: stale *and* weak scores highest.
 *
 * The product form is deliberate. A sum would let a cell the player has already
 * mastered float to the top purely because it is old, and would let a genuinely
 * weak cell practised yesterday dominate every session. Multiplying means a cell
 * has to be both neglected and shaky to be urgent.
 */
export function priorityScore(cell: MasteryCell, today: DayKey): number {
  const staleness = stalenessDays(cell, today);
  const weakness = Math.max(0, 100 - cell.meanComposite);
  // +1 keeps a cell practised today from scoring exactly zero, so a weak cell
  // still ranks above a strong one when everything was practised recently.
  return (staleness + 1) * weakness;
}

export interface QuestSelectionOptions {
  readonly count: number;
  readonly today: DayKey;
  /**
   * Deterministic random source in [0, 1). Injected rather than calling
   * `Math.random` so `core/` stays pure and the scheduler is testable.
   */
  readonly random?: () => number;
  /**
   * How much shuffle to apply. 0 is strictly by priority; higher values trade
   * precision for variety, which keeps sessions from feeling mechanical.
   */
  readonly jitter?: number;
}

/**
 * Picks the next cells to practise.
 *
 * Takes the top candidates by priority and shuffles within that band, so the
 * selection is always sensible but never identical two days running — a fixed
 * order is exactly the autopilot trap the practice advice warns about.
 */
export function selectQuestCells(
  cells: readonly MasteryCell[],
  options: QuestSelectionOptions
): MasteryCell[] {
  const { count, today } = options;
  if (count <= 0 || cells.length === 0) return [];

  const random = options.random ?? (() => 0.5);
  const jitter = options.jitter ?? 0.25;

  const scored = cells.map((cell) => {
    const base = priorityScore(cell, today);
    // Jitter is proportional, so it perturbs the order without ever letting a
    // fully-mastered cell leapfrog a badly-neglected one.
    const noise = 1 + (random() - 0.5) * 2 * jitter;
    return { cell, score: base * noise };
  });

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, Math.min(count, scored.length)).map((s) => s.cell);
}

/** Cells that have not yet reached gold, for the "incomplete cells glow" display. */
export function incompleteCells(cells: readonly MasteryCell[]): MasteryCell[] {
  return cells.filter((c) => c.tier !== 'gold');
}

export interface MasterySummary {
  readonly total: number;
  readonly bronze: number;
  readonly silver: number;
  readonly gold: number;
  readonly none: number;
  /** 0–1 share of the grid at gold. */
  readonly goldFraction: number;
}

/** Grid totals for the mastery screen. */
export function summariseMastery(cells: readonly MasteryCell[]): MasterySummary {
  const counts = { none: 0, bronze: 0, silver: 0, gold: 0 };
  for (const cell of cells) counts[cell.tier] += 1;

  return {
    total: cells.length,
    bronze: counts.bronze,
    silver: counts.silver,
    gold: counts.gold,
    none: counts.none,
    goldFraction: cells.length === 0 ? 0 : counts.gold / cells.length,
  };
}

/** Builds a stable cell id from its coordinates. */
export function cellId(drillId: string, tonic: number, hand: string): string {
  return `${drillId}:${tonic}:${hand}`;
}
