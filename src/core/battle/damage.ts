/**
 * How much HP one chord strike takes off a boss.
 *
 * Damage is deliberately *graded*, not binary. A boss phase names a chord; the
 * player either lands it, lands most of it, or lands it spread. Paying zero for
 * everything short of perfect would make the fight a pass/fail gate wearing a
 * health bar, and the whole point of the no-lose design is that effort always
 * converts into something — damage banks as XP whether or not the boss falls.
 * So a rolled chord still hurts it, just less.
 *
 * ## Why the combo tier arrives as an argument
 *
 * The escalation curve is `tierForCombo` in `audio/stems`, and this module must
 * not invent a second one. It also cannot import it: `src/core/` is pure by
 * ESLint rule and `audio/` is a sibling layer, which is the same reason core
 * takes a clock as an argument instead of reading `performance.now()`. The tier
 * is therefore passed in by the caller in `game/`, which owns the live combo and
 * calls `tierForCombo` itself.
 *
 * That leaves one risk — the two layers drifting apart — and it is closed by
 * test rather than by comment. `damageMultiplierForTier` is derived from
 * `COMBO_TIERS` in `core/progression/xp`, which is the same table the XP award
 * uses, and `game/useBattleSession.test.ts` asserts tier for tier that the
 * multiplier here matches the bonus XP pays at each stem threshold. The reward
 * the player hears, the reward they receive and the damage they deal all move
 * together, or a test fails.
 *
 * Pure: no clock, no I/O.
 */

import { COMBO_TIERS } from '../progression/xp';
import { CHORD_SPREAD_TOLERANCE_MS } from '../scoring/scoring';
import type { ChordMatch } from '../theory/chordMatch';

/**
 * HP a flawless strike takes at combo tier 0.
 *
 * Boss HP is denominated in these points rather than in a percentage, so the
 * arithmetic stays integral and a phase can be specified as "this many clean
 * strikes". The screen converts to a percentage for display, because "held at
 * 38%" is the fact the player is owed and "held at 380 HP" is not.
 */
export const STRIKE_BASE_DAMAGE = 100;

/**
 * Damage multipliers by combo tier, lowest tier first.
 *
 * Derived from `COMBO_TIERS` rather than retyped. That table is written highest
 * threshold first because `comboBonus` scans it top-down for the first tier a
 * combo reaches; a tier *index* counts upward from zero, so the order is
 * reversed once, here, and the correspondence is asserted by test.
 */
const TIER_MULTIPLIERS: readonly number[] = [...COMBO_TIERS]
  .sort((a, b) => a.minCombo - b.minCombo)
  .map((tier) => tier.bonus);

/**
 * Damage multiplier for a combo tier.
 *
 * Clamped at both ends rather than throwing: a tier is derived from a live
 * combo counter on the hot path, and a fight should not end in an exception
 * because a combo went somewhere this table did not expect.
 */
export function damageMultiplierForTier(tier: number): number {
  const index = Math.min(Math.max(Math.floor(tier), 0), TIER_MULTIPLIERS.length - 1);
  return TIER_MULTIPLIERS[index] ?? 1;
}

/** Number of tiers the damage curve knows about, for tests and for the HUD. */
export const DAMAGE_TIER_COUNT = TIER_MULTIPLIERS.length;

/**
 * Floor for the tightness factor.
 *
 * A chord that arrives badly spread is still a chord: every tone is there, the
 * player found the shape, and the thing that needs work is the simultaneity.
 * Scaling that to zero would tell them they had played nothing, which is both
 * untrue and the shaming register the mode is built to avoid. Half damage says
 * "that landed, and it landed loose" — which is exactly what the diagnosis card
 * will go on to say in words.
 */
export const MIN_TIGHTNESS = 0.5;

/**
 * Spread at which tightness bottoms out, as a multiple of the tolerance.
 *
 * `CHORD_SPREAD_TOLERANCE_MS` is 45 ms and already sits between the `perfect`
 * (35) and `great` (70) timing windows, so a chord inside it reads as tight.
 * Three times that is 135 ms — past the `good` window of 120, by which point the
 * notes are audibly separate events rather than a chord.
 */
export const TIGHTNESS_FLOOR_MULTIPLE = 3;

/** How much one unasked-for tone costs, as a share of the strike. */
export const EXTRA_NOTE_PENALTY = 0.25;

/**
 * What a wrong bass costs when the phase demanded a slash bass.
 *
 * A C/D with the D on top is a C add9 — the inversion is the entire content of
 * the symbol — so this is a real error rather than a voicing preference. It is
 * still only a partial loss, because every tone was found.
 */
export const WRONG_BASS_FACTOR = 0.85;

export interface StrikeQuality {
  /** The set arithmetic between what was played and what the phase demanded. */
  readonly match: ChordMatch;
  /**
   * Milliseconds between the first and last note of the played chord.
   *
   * Zero for a single note and for a perfectly simultaneous chord alike, which
   * is correct: neither has a spread.
   */
  readonly spreadMs: number;
  /** True when the player played anything at all in this strike's window. */
  readonly landed: boolean;
}

export interface DamageBreakdown {
  /** HP removed, rounded to a whole point. */
  readonly amount: number;
  readonly base: number;
  /** Share of the demanded tones that sounded, 0–1. */
  readonly completeness: number;
  /** 1 when the chord landed together, falling to `MIN_TIGHTNESS` when spread. */
  readonly tightness: number;
  /** Multiplier for unasked-for tones, 1 when there were none. */
  readonly extraFactor: number;
  /** Multiplier for a demanded slash bass that was not in the bass. */
  readonly bassFactor: number;
  readonly tierMultiplier: number;
  readonly comboTier: number;
  /**
   * True only for a strike that was complete, tight, unpadded and correctly
   * bassed — the thing the phase actually asked for.
   *
   * Kept distinct from `amount > 0` so the HUD can punch in a hit marker for a
   * genuine clean strike rather than for anything that grazed the boss.
   */
  readonly clean: boolean;
}

/**
 * How tightly a chord landed, 0–1.
 *
 * Exported because the diagnosis card needs the same reading to decide whether
 * "arrived spread" is the honest thing to say, and two functions computing it
 * separately would eventually disagree about a chord the player is looking at.
 */
export function tightnessFor(spreadMs: number): number {
  const tolerance = CHORD_SPREAD_TOLERANCE_MS;
  if (spreadMs <= tolerance) return 1;

  const floorMs = tolerance * TIGHTNESS_FLOOR_MULTIPLE;
  if (spreadMs >= floorMs) return MIN_TIGHTNESS;

  // Linear between the tolerance and the floor, so the feedback is continuous:
  // a chord that tightens by 10 ms deals visibly more damage than it did.
  const t = (spreadMs - tolerance) / (floorMs - tolerance);
  return 1 - t * (1 - MIN_TIGHTNESS);
}

/**
 * Damage for one strike at one combo tier.
 *
 * Every factor is multiplicative and every one is reported, so the HUD can show
 * the player where the number came from instead of handing them an opaque total
 * — the same reason `awardXp` returns a breakdown.
 *
 * Silence deals nothing and is not an error. A phase whose clock runs out with
 * the player not playing produces a diagnosis, not a crash.
 */
export function damageForStrike(quality: StrikeQuality, comboTier: number): DamageBreakdown {
  const tierMultiplier = damageMultiplierForTier(comboTier);
  const { match } = quality;

  if (!quality.landed || match.completeness <= 0) {
    return {
      amount: 0,
      base: STRIKE_BASE_DAMAGE,
      completeness: match.completeness,
      tightness: 1,
      extraFactor: 1,
      bassFactor: 1,
      tierMultiplier,
      comboTier,
      clean: false,
    };
  }

  const tightness = tightnessFor(quality.spreadMs);

  // Bounded rather than linear, so a hand mashed onto the keys decays towards
  // nothing instead of crossing into negative damage.
  const extraFactor = 1 / (1 + match.extraPitchClasses.length * EXTRA_NOTE_PENALTY);
  const bassFactor = match.bassCorrect === false ? WRONG_BASS_FACTOR : 1;

  const raw =
    STRIKE_BASE_DAMAGE *
    match.completeness *
    tightness *
    extraFactor *
    bassFactor *
    tierMultiplier;

  return {
    // Floored at 1 for anything that landed: a strike that found part of the
    // chord must never round down to "nothing happened".
    amount: Math.max(1, Math.round(raw)),
    base: STRIKE_BASE_DAMAGE,
    completeness: match.completeness,
    tightness,
    extraFactor,
    bassFactor,
    tierMultiplier,
    comboTier,
    clean: match.matched && tightness === 1,
  };
}

/**
 * XP banked for damage dealt.
 *
 * The load-bearing property is that this is a function of damage alone — not of
 * whether the boss fell. A battle that ends with the boss standing still pays,
 * because the player still did the work, and that is what stops the clock
 * running out from reading as a loss.
 *
 * Scaled so a full-length fight is worth roughly one drill attempt rather than
 * being the efficient way to level: Battle is a test of vocabulary under
 * pressure, not an XP faucet.
 */
export const XP_PER_DAMAGE = 0.12;

export function xpForDamage(damageDealt: number): number {
  if (damageDealt <= 0) return 0;
  return Math.round(damageDealt * XP_PER_DAMAGE);
}
