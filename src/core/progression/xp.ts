/**
 * XP, levels and the streak economy.
 *
 * Every number here is deliberate rather than tuned by feel, because these
 * values decide whether the loop is motivating or grindy. They are all pure
 * functions of a result plus a profile, so they can be re-simulated over a
 * synthetic month of practice in a test.
 */

import type { Grade } from '../scoring/scoring';

/** Base XP for completing any drill attempt, before multipliers. */
export const BASE_XP = 100;

/** Streak multiplier caps here so a long streak cannot trivialise progression. */
export const MAX_STREAK_MULTIPLIER = 2.5;

/** Each streak day adds this much to the multiplier. */
export const STREAK_MULTIPLIER_PER_DAY = 0.05;

/**
 * Combo bonus tiers. Reaching a tier multiplies the attempt's XP.
 * These match the audio/visual escalation tiers so the reward the player *sees*
 * and the reward they *get* line up.
 */
export const COMBO_TIERS: readonly { minCombo: number; bonus: number }[] = [
  { minCombo: 100, bonus: 1.5 },
  { minCombo: 50, bonus: 1.3 },
  { minCombo: 25, bonus: 1.15 },
  { minCombo: 10, bonus: 1.05 },
  { minCombo: 0, bonus: 1 },
];

/** Streak multiplier for a given streak length, capped. */
export function streakMultiplier(streakDays: number): number {
  if (streakDays <= 0) return 1;
  return Math.min(1 + STREAK_MULTIPLIER_PER_DAY * streakDays, MAX_STREAK_MULTIPLIER);
}

/** Combo bonus multiplier for a max combo. */
export function comboBonus(maxCombo: number): number {
  for (const tier of COMBO_TIERS) {
    if (maxCombo >= tier.minCombo) return tier.bonus;
  }
  return 1;
}

export interface XpInput {
  /** 0–100 composite from the scoring engine. */
  readonly composite: number;
  readonly maxCombo: number;
  readonly streakDays: number;
  /**
   * Difficulty multiplier for the drill instance — derived from the ladder
   * position, so a sixteenth-note pass at 120bpm is worth more than whole notes
   * at 60bpm.
   */
  readonly difficultyMultiplier: number;
  /** Set on the first clean attempt of the Daily Challenge. */
  readonly dailyChallengeBonus?: number;
}

export interface XpBreakdown {
  readonly base: number;
  readonly difficultyMultiplier: number;
  readonly performanceFactor: number;
  readonly comboBonus: number;
  readonly streakMultiplier: number;
  readonly dailyChallengeBonus: number;
  readonly total: number;
}

/**
 * Awards XP for an attempt, returning the full breakdown so the results card can
 * show the player exactly where each point came from. An opaque total would
 * waste the most motivating moment in the loop.
 *
 * XP scales with the composite rather than being all-or-nothing: a C-grade pass
 * still earns something, because the practice still happened.
 */
export function awardXp(input: XpInput): XpBreakdown {
  const performanceFactor = Math.max(0, input.composite) / 100;
  const combo = comboBonus(input.maxCombo);
  const streak = streakMultiplier(input.streakDays);
  const daily = input.dailyChallengeBonus ?? 1;

  const total = Math.round(
    BASE_XP * input.difficultyMultiplier * performanceFactor * combo * streak * daily
  );

  return {
    base: BASE_XP,
    difficultyMultiplier: input.difficultyMultiplier,
    performanceFactor,
    comboBonus: combo,
    streakMultiplier: streak,
    dailyChallengeBonus: daily,
    total,
  };
}

/**
 * Difficulty multiplier from a ladder rung index (0–34).
 *
 * Rises from 1.0 at the easiest rung to roughly 2.7 at the hardest, so climbing
 * the ladder is always worth more than farming the bottom of it.
 */
export function difficultyMultiplierForRung(rungIndex: number, ladderSize = 35): number {
  if (ladderSize <= 1) return 1;
  const t = Math.min(Math.max(rungIndex, 0), ladderSize - 1) / (ladderSize - 1);
  return 1 + t * 1.7;
}

/**
 * Total XP required to *reach* a level, using a quadratic curve.
 *
 * Level 1 starts at 0. The gap between levels widens steadily, which keeps early
 * levels fast (motivating at the start) without making level 30 arrive in a week.
 */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  const n = level - 1;
  return 250 * n * n + 250 * n;
}

/** Level reached with a given lifetime XP total. */
export function levelForXp(totalXp: number): number {
  if (totalXp <= 0) return 1;
  let level = 1;
  while (xpForLevel(level + 1) <= totalXp) level += 1;
  return level;
}

export interface LevelProgress {
  readonly level: number;
  readonly xpIntoLevel: number;
  readonly xpForNextLevel: number;
  /** 0–1 progress towards the next level, for the XP bar. */
  readonly fraction: number;
}

/** Level progress for the XP bar. */
export function levelProgress(totalXp: number): LevelProgress {
  const level = levelForXp(totalXp);
  const floor = xpForLevel(level);
  const ceiling = xpForLevel(level + 1);
  const span = ceiling - floor;
  const into = totalXp - floor;

  return {
    level,
    xpIntoLevel: into,
    xpForNextLevel: span,
    fraction: span === 0 ? 0 : into / span,
  };
}

/** Minimum grade that counts as "clean" for daily-challenge bonus purposes. */
export const CLEAN_ATTEMPT_GRADE: Grade = 'A';

/** Grade ranking, best first, for threshold comparisons. */
const GRADE_ORDER: readonly Grade[] = ['S', 'A', 'B', 'C', 'D'];

/** True when `grade` is at least as good as `threshold`. */
export function gradeAtLeast(grade: Grade, threshold: Grade): boolean {
  return GRADE_ORDER.indexOf(grade) <= GRADE_ORDER.indexOf(threshold);
}
