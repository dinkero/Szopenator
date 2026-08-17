/**
 * Combo-tier logic for the adaptive music layers.
 *
 * Kept separate from `AdaptiveMusic` and free of any Tone.js import so the rules
 * that decide *when* a stem enters or leaves can be unit tested without an
 * AudioContext. `AdaptiveMusic` then only has to translate these decisions into
 * gain ramps.
 *
 * This does not live in `src/core/` because it is an audio-presentation concern
 * rather than teaching logic, but it obeys the same purity discipline.
 */

/** The stems, in the order they layer in as the combo climbs. */
export type StemName = 'hat' | 'bass' | 'arp' | 'pad';

export const STEM_ORDER: readonly StemName[] = ['hat', 'bass', 'arp', 'pad'];

/**
 * Combo at which each stem enters.
 *
 * These match the XP combo tiers in `core/progression/xp` on purpose: the reward
 * the player *hears* and the reward they *receive* arrive at the same moment,
 * so the audio escalation is an honest signal rather than decoration.
 */
export const STEM_TIERS: readonly { readonly stem: StemName; readonly minCombo: number }[] = [
  { stem: 'hat', minCombo: 10 },
  { stem: 'bass', minCombo: 25 },
  { stem: 'arp', minCombo: 50 },
  { stem: 'pad', minCombo: 100 },
];

/** Tier index for a combo: 0 = no stems, 4 = every stem. */
export function tierForCombo(combo: number): number {
  let tier = 0;
  for (const { minCombo } of STEM_TIERS) {
    if (combo >= minCombo) tier += 1;
  }
  return tier;
}

/** Stems that should be audible at a given combo. */
export function activeStems(combo: number): StemName[] {
  return STEM_TIERS.filter((t) => combo >= t.minCombo).map((t) => t.stem);
}

/**
 * Visual/audio intensity for a combo, 0–1.
 *
 * Drives the `--combo-intensity` CSS variable as well as filter brightness.
 * Scaled against the top tier so intensity reaches 1 exactly when the last stem
 * enters, rather than drifting upward forever.
 */
export function comboIntensity(combo: number): number {
  const top = STEM_TIERS.at(-1)?.minCombo ?? 100;
  return Math.min(1, Math.max(0, combo / top));
}

/** Combo needed for the next stem, or `null` once everything is playing. */
export function nextStemThreshold(combo: number): number | null {
  for (const { minCombo } of STEM_TIERS) {
    if (combo < minCombo) return minCombo;
  }
  return null;
}

/** The stem that just entered at this combo, or `null` if none did. */
export function stemEnteringAt(combo: number): StemName | null {
  return STEM_TIERS.find((t) => t.minCombo === combo)?.stem ?? null;
}

export interface StemTransition {
  /** Stems to fade in. */
  readonly enter: readonly StemName[];
  /** Stems to cut. */
  readonly exit: readonly StemName[];
  /**
   * True when the combo broke — stems were lost rather than gained.
   *
   * The break gets the filtered downsweep: a physical, mixer-brain-satisfying
   * loss signal rather than a sound simply stopping.
   */
  readonly isBreak: boolean;
}

/**
 * Works out which stems change between two combo values.
 *
 * Returning both lists rather than just a tier number lets the caller ramp each
 * stem individually, which is what makes the transition musical instead of a
 * hard switch.
 */
export function stemTransition(previousCombo: number, nextCombo: number): StemTransition {
  const before = new Set(activeStems(previousCombo));
  const after = new Set(activeStems(nextCombo));

  const enter = STEM_ORDER.filter((s) => after.has(s) && !before.has(s));
  const exit = STEM_ORDER.filter((s) => before.has(s) && !after.has(s));

  return { enter, exit, isBreak: exit.length > 0 };
}
