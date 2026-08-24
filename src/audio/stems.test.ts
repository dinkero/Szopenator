import { describe, expect, it } from 'vitest';
import { COMBO_TIERS } from '../core/progression/xp';
import {
  OVERDRIVE_MAX_COMBO,
  OVERDRIVE_START_COMBO,
  STEM_ORDER,
  STEM_TIERS,
  activeStems,
  comboIntensity,
  nextStemThreshold,
  overdriveIntensity,
  stemEnteringAt,
  stemTransition,
  tierForCombo,
} from './stems';

describe('stem tiers', () => {
  it('layers in at 10, 25, 50 and 100', () => {
    expect(STEM_TIERS.map((t) => t.minCombo)).toEqual([10, 25, 50, 100]);
  });

  it('matches the XP combo bonus tiers exactly', () => {
    // The reward the player hears and the reward they receive must arrive at
    // the same moment, or the audio escalation is a lie.
    const xpTiers = COMBO_TIERS.filter((t) => t.minCombo > 0)
      .map((t) => t.minCombo)
      .sort((a, b) => a - b);
    expect(STEM_TIERS.map((t) => t.minCombo)).toEqual(xpTiers);
  });

  it('orders the stems hat, bass, arp, pad', () => {
    expect(STEM_ORDER).toEqual(['hat', 'bass', 'arp', 'pad']);
    expect(STEM_TIERS.map((t) => t.stem)).toEqual([...STEM_ORDER]);
  });
});

describe('tierForCombo', () => {
  it('is zero below the first threshold', () => {
    expect(tierForCombo(0)).toBe(0);
    expect(tierForCombo(9)).toBe(0);
  });

  it('climbs one tier per threshold', () => {
    expect(tierForCombo(10)).toBe(1);
    expect(tierForCombo(25)).toBe(2);
    expect(tierForCombo(50)).toBe(3);
    expect(tierForCombo(100)).toBe(4);
  });

  it('stays at the top tier beyond the last threshold', () => {
    expect(tierForCombo(500)).toBe(4);
  });

  it('treats a negative combo as no tier', () => {
    expect(tierForCombo(-5)).toBe(0);
  });
});

describe('activeStems', () => {
  it('is empty below the first tier', () => {
    expect(activeStems(0)).toEqual([]);
    expect(activeStems(9)).toEqual([]);
  });

  it('accumulates rather than replacing', () => {
    // Each tier adds a layer; it does not swap one stem for another.
    expect(activeStems(10)).toEqual(['hat']);
    expect(activeStems(25)).toEqual(['hat', 'bass']);
    expect(activeStems(50)).toEqual(['hat', 'bass', 'arp']);
    expect(activeStems(100)).toEqual(['hat', 'bass', 'arp', 'pad']);
  });

  it('includes a stem exactly at its threshold', () => {
    expect(activeStems(10)).toContain('hat');
    expect(activeStems(9)).not.toContain('hat');
  });
});

describe('comboIntensity', () => {
  it('is 0 at no combo and 1 at the top tier', () => {
    expect(comboIntensity(0)).toBe(0);
    expect(comboIntensity(100)).toBe(1);
  });

  it('rises monotonically between the ends', () => {
    expect(comboIntensity(50)).toBeCloseTo(0.5);
    expect(comboIntensity(25)).toBeCloseTo(0.25);
  });

  it('clamps rather than exceeding 1', () => {
    // The CSS variable it drives must stay in range or the bloom blows out.
    expect(comboIntensity(1000)).toBe(1);
    expect(comboIntensity(-10)).toBe(0);
  });
});

describe('nextStemThreshold', () => {
  it('points at the next layer to earn', () => {
    expect(nextStemThreshold(0)).toBe(10);
    expect(nextStemThreshold(10)).toBe(25);
    expect(nextStemThreshold(99)).toBe(100);
  });

  it('is null once everything is playing', () => {
    expect(nextStemThreshold(100)).toBeNull();
    expect(nextStemThreshold(250)).toBeNull();
  });
});

describe('stemEnteringAt', () => {
  it('names the stem arriving exactly at a threshold', () => {
    expect(stemEnteringAt(10)).toBe('hat');
    expect(stemEnteringAt(100)).toBe('pad');
  });

  it('is null between thresholds', () => {
    expect(stemEnteringAt(11)).toBeNull();
    expect(stemEnteringAt(0)).toBeNull();
  });
});

describe('stemTransition', () => {
  it('reports nothing to do when the tier is unchanged', () => {
    // Called on every hit, so the common case must be a no-op.
    const transition = stemTransition(11, 12);
    expect(transition.enter).toEqual([]);
    expect(transition.exit).toEqual([]);
    expect(transition.isBreak).toBe(false);
  });

  it('reports a stem entering when a tier is reached', () => {
    const transition = stemTransition(9, 10);
    expect(transition.enter).toEqual(['hat']);
    expect(transition.exit).toEqual([]);
    expect(transition.isBreak).toBe(false);
  });

  it('reports every stem lost when the combo breaks', () => {
    const transition = stemTransition(60, 0);
    expect(transition.exit).toEqual(['hat', 'bass', 'arp']);
    expect(transition.enter).toEqual([]);
    expect(transition.isBreak).toBe(true);
  });

  it('flags a break whenever any stem is cut', () => {
    // Dropping from 50 to 30 still loses the arp, and must still downsweep.
    const transition = stemTransition(50, 30);
    expect(transition.exit).toEqual(['arp']);
    expect(transition.isBreak).toBe(true);
  });

  it('handles a jump across several tiers at once', () => {
    const transition = stemTransition(0, 100);
    expect(transition.enter).toEqual(['hat', 'bass', 'arp', 'pad']);
    expect(transition.isBreak).toBe(false);
  });

  it('returns stems in layering order, not arbitrary order', () => {
    const transition = stemTransition(0, 50);
    expect(transition.enter).toEqual(['hat', 'bass', 'arp']);
  });

  it('is a no-op from zero to zero', () => {
    const transition = stemTransition(0, 0);
    expect(transition.enter).toEqual([]);
    expect(transition.exit).toEqual([]);
    expect(transition.isBreak).toBe(false);
  });
});

/**
 * Overdrive: the headroom above the top stem tier.
 *
 * `comboIntensity` clamps at 1 when the last stem enters, and it must: there are
 * exactly four stems and four tiers, so past combo 100 there is nothing left to
 * layer in. But a player holding a 200-note run deserves a screen that keeps
 * responding, and the answer is a second channel rather than a fifth stem that
 * does not exist.
 */
describe('overdrive', () => {
  it('starts exactly where comboIntensity stops climbing', () => {
    // Not an independent number: a gap or an overlap between the two channels
    // would show as a visible stall or a jump at combo 100.
    expect(OVERDRIVE_START_COMBO).toBe(STEM_TIERS.at(-1)?.minCombo);
    expect(comboIntensity(OVERDRIVE_START_COMBO)).toBe(1);
    expect(overdriveIntensity(OVERDRIVE_START_COMBO)).toBe(0);
  });

  it('stays at zero for the whole range the stems still cover', () => {
    for (const combo of [0, 1, 9, 10, 25, 50, 99]) {
      expect(overdriveIntensity(combo)).toBe(0);
    }
  });

  it('ramps to one at the top of the range', () => {
    expect(overdriveIntensity(OVERDRIVE_MAX_COMBO)).toBe(1);
    expect(overdriveIntensity(175)).toBeCloseTo(0.5, 5);
  });

  it('clamps rather than climbing forever', () => {
    // The reason `comboIntensity` clamps in the first place: an unbounded value
    // driving a CSS filter would keep brightening past anything legible.
    expect(overdriveIntensity(1000)).toBe(1);
    expect(overdriveIntensity(Number.MAX_SAFE_INTEGER)).toBe(1);
  });

  it('never goes negative on a broken combo', () => {
    expect(overdriveIntensity(0)).toBe(0);
    expect(overdriveIntensity(-50)).toBe(0);
  });

  it('rises monotonically', () => {
    let previous = -1;
    for (let combo = 0; combo <= 300; combo += 5) {
      const value = overdriveIntensity(combo);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });

  it('leaves comboIntensity untouched', () => {
    // Two facts, two functions. `comboIntensity` is used to drive filter
    // brightness against the stems and is pinned by the tests above; overdrive
    // must not have quietly changed its meaning.
    expect(comboIntensity(50)).toBe(0.5);
    expect(comboIntensity(200)).toBe(1);
  });
});
