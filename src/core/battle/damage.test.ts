/**
 * Damage arithmetic.
 *
 * Two things are being pinned here. The first is that damage is *graded* — a
 * chord that arrives spread still hurts the boss, because the no-lose design
 * rests on effort always converting into something. The second is that the
 * escalation curve is the one that already exists: the multipliers are derived
 * from `COMBO_TIERS`, and a test asserts the derivation rather than trusting the
 * comment above it.
 */

import { describe, expect, it } from 'vitest';
import { COMBO_TIERS } from '../progression/xp';
import { CHORD_SPREAD_TOLERANCE_MS } from '../scoring/scoring';
import { matchChordAttempt } from '../theory/chordMatch';
import { spec } from '../testing/chordFixtures';
import {
  DAMAGE_TIER_COUNT,
  EXTRA_NOTE_PENALTY,
  MIN_TIGHTNESS,
  STRIKE_BASE_DAMAGE,
  TIGHTNESS_FLOOR_MULTIPLE,
  WRONG_BASS_FACTOR,
  XP_PER_DAMAGE,
  damageForStrike,
  damageMultiplierForTier,
  tightnessFor,
  xpForDamage,
} from './damage';

/** C major triad, root position: the reference target throughout. */
const C_MAJOR = spec(0, 'major');

/** A perfectly landed C major triad. */
function cleanStrike(comboTier = 0) {
  return damageForStrike(
    { match: matchChordAttempt([60, 64, 67], C_MAJOR), spreadMs: 0, landed: true },
    comboTier
  );
}

describe('damageMultiplierForTier', () => {
  it('has one multiplier per combo tier', () => {
    expect(DAMAGE_TIER_COUNT).toBe(COMBO_TIERS.length);
  });

  it('matches the XP combo bonuses tier for tier', () => {
    // The reward the player hears, the reward they receive and the damage they
    // deal must all move together. Derived from the same table rather than
    // retyped, and asserted so a future edit to one cannot silently orphan the
    // other.
    const ascending = [...COMBO_TIERS].sort((a, b) => a.minCombo - b.minCombo);

    ascending.forEach((tier, index) => {
      expect(damageMultiplierForTier(index)).toBe(tier.bonus);
    });
  });

  it('starts at 1 so tier zero is the honest baseline', () => {
    expect(damageMultiplierForTier(0)).toBe(1);
  });

  it('rises monotonically with the tier', () => {
    const values = Array.from({ length: DAMAGE_TIER_COUNT }, (_, i) => damageMultiplierForTier(i));
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]).toBeGreaterThan(values[i - 1] ?? 0);
    }
  });

  it('clamps rather than throwing on a tier outside the table', () => {
    // Derived from a live combo counter on the hot path: a fight must not end in
    // an exception because a combo went somewhere unexpected.
    expect(damageMultiplierForTier(-3)).toBe(damageMultiplierForTier(0));
    expect(damageMultiplierForTier(99)).toBe(damageMultiplierForTier(DAMAGE_TIER_COUNT - 1));
  });
});

describe('tightnessFor', () => {
  it('is full inside the chord spread tolerance', () => {
    expect(tightnessFor(0)).toBe(1);
    expect(tightnessFor(CHORD_SPREAD_TOLERANCE_MS)).toBe(1);
  });

  it('never falls below the floor, however spread the chord', () => {
    // A badly rolled chord is still a chord: every tone is there and the player
    // found the shape. Scaling it to zero would say they had played nothing.
    expect(tightnessFor(10_000)).toBe(MIN_TIGHTNESS);
  });

  it('decays continuously between the tolerance and the floor', () => {
    const floor = CHORD_SPREAD_TOLERANCE_MS * TIGHTNESS_FLOOR_MULTIPLE;
    const mid = tightnessFor((CHORD_SPREAD_TOLERANCE_MS + floor) / 2);

    expect(mid).toBeLessThan(1);
    expect(mid).toBeGreaterThan(MIN_TIGHTNESS);
  });

  it('rewards a chord that tightens', () => {
    expect(tightnessFor(60)).toBeGreaterThan(tightnessFor(90));
  });
});

describe('damageForStrike', () => {
  it('pays full base damage for a clean strike at tier zero', () => {
    expect(cleanStrike().amount).toBe(STRIKE_BASE_DAMAGE);
  });

  it('marks a complete, tight, unpadded strike as clean', () => {
    expect(cleanStrike().clean).toBe(true);
  });

  it('scales with the combo tier', () => {
    const base = cleanStrike(0).amount;
    const top = cleanStrike(DAMAGE_TIER_COUNT - 1).amount;

    expect(top).toBeGreaterThan(base);
    expect(top).toBe(Math.round(base * damageMultiplierForTier(DAMAGE_TIER_COUNT - 1)));
  });

  it('deals nothing for silence, and does not treat it as an error', () => {
    // A phase whose clock runs out with the player not playing must produce a
    // diagnosis, not a crash.
    const strike = damageForStrike(
      { match: matchChordAttempt([], C_MAJOR), spreadMs: 0, landed: false },
      0
    );

    expect(strike.amount).toBe(0);
    expect(strike.clean).toBe(false);
  });

  describe('adversarial chord cases', () => {
    it('still damages the boss when the chord arrives rolled', () => {
      const rolled = damageForStrike(
        { match: matchChordAttempt([60, 64, 67], C_MAJOR), spreadMs: 90, landed: true },
        0
      );

      expect(rolled.amount).toBeGreaterThan(0);
      expect(rolled.amount).toBeLessThan(STRIKE_BASE_DAMAGE);
      // Every tone was there, so this is a timing note and not a wrong chord.
      expect(rolled.completeness).toBe(1);
      expect(rolled.clean).toBe(false);
    });

    it('reads a chord played as an arpeggio as maximally spread', () => {
      const arpeggiated = damageForStrike(
        { match: matchChordAttempt([60, 64, 67], C_MAJOR), spreadMs: 400, landed: true },
        0
      );

      expect(arpeggiated.tightness).toBe(MIN_TIGHTNESS);
      expect(arpeggiated.amount).toBe(Math.round(STRIKE_BASE_DAMAGE * MIN_TIGHTNESS));
    });

    it('pays partial damage for an omitted third', () => {
      // Two of three tones sounded. The third carries the chord's quality, so
      // this is the most consequential tone to drop — and it still counts for
      // something, because the player found the rest of the shape.
      const omitted = damageForStrike(
        { match: matchChordAttempt([60, 67], C_MAJOR), spreadMs: 0, landed: true },
        0
      );

      expect(omitted.completeness).toBeCloseTo(2 / 3, 5);
      expect(omitted.amount).toBe(Math.round(STRIKE_BASE_DAMAGE * (2 / 3)));
    });

    it('is unmoved by a doubled root', () => {
      // Doubling is a voicing choice, not an error. `matchChordAttempt` compares
      // pitch-class sets, so the duplicate simply is not a second tone.
      const doubled = damageForStrike(
        { match: matchChordAttempt([48, 60, 64, 67], C_MAJOR), spreadMs: 0, landed: true },
        0
      );

      expect(doubled.amount).toBe(STRIKE_BASE_DAMAGE);
      expect(doubled.clean).toBe(true);
    });

    it('is unmoved by a chord voiced an octave up', () => {
      // Voicing is free in a chord phase; only the bass is register-sensitive,
      // and only when a slash bass was demanded.
      const octaveUp = damageForStrike(
        { match: matchChordAttempt([72, 76, 79], C_MAJOR), spreadMs: 0, landed: true },
        0
      );

      expect(octaveUp.amount).toBe(STRIKE_BASE_DAMAGE);
    });

    it('discounts a chord padded with extra tones', () => {
      const padded = damageForStrike(
        { match: matchChordAttempt([60, 62, 64, 67], C_MAJOR), spreadMs: 0, landed: true },
        0
      );

      expect(padded.extraFactor).toBeCloseTo(1 / (1 + EXTRA_NOTE_PENALTY), 5);
      expect(padded.amount).toBeLessThan(STRIKE_BASE_DAMAGE);
      expect(padded.clean).toBe(false);
    });

    it('decays towards nothing rather than going negative on a mashed hand', () => {
      const mashed = damageForStrike(
        {
          match: matchChordAttempt([60, 61, 62, 63, 64, 65, 66, 67], C_MAJOR),
          spreadMs: 0,
          landed: true,
        },
        0
      );

      expect(mashed.amount).toBeGreaterThan(0);
      expect(mashed.amount).toBeLessThan(STRIKE_BASE_DAMAGE / 2);
    });

    it('discounts a demanded slash bass that is not in the bass', () => {
      // A C/D with the D on top is a C add9 — the inversion is the whole content
      // of the symbol, so this is a genuine error rather than a preference.
      const target = spec(0, 'major', 2);
      const wrongBass = damageForStrike(
        { match: matchChordAttempt([60, 64, 67, 74], target), spreadMs: 0, landed: true },
        0
      );

      expect(wrongBass.bassFactor).toBe(WRONG_BASS_FACTOR);
      expect(wrongBass.amount).toBe(Math.round(STRIKE_BASE_DAMAGE * WRONG_BASS_FACTOR));
    });

    it('pays full damage when the slash bass is where it belongs', () => {
      const target = spec(0, 'major', 2);
      const correct = damageForStrike(
        { match: matchChordAttempt([50, 60, 64, 67], target), spreadMs: 0, landed: true },
        0
      );

      expect(correct.bassFactor).toBe(1);
      expect(correct.clean).toBe(true);
    });

    it('never rounds a strike that landed down to nothing', () => {
      // One tone of a four-tone chord, badly spread, at the lowest tier: still a
      // strike, and it must register as one.
      const barely = damageForStrike(
        { match: matchChordAttempt([60], spec(0, 'major7')), spreadMs: 500, landed: true },
        0
      );

      expect(barely.amount).toBeGreaterThanOrEqual(1);
    });
  });

  it('reports every factor so the HUD can show where the number came from', () => {
    const strike = cleanStrike(2);

    expect(strike.base).toBe(STRIKE_BASE_DAMAGE);
    expect(strike.comboTier).toBe(2);
    expect(strike.tierMultiplier).toBe(damageMultiplierForTier(2));
    expect(strike.tightness).toBe(1);
    expect(strike.extraFactor).toBe(1);
    expect(strike.bassFactor).toBe(1);
  });
});

describe('xpForDamage', () => {
  it('pays nothing for no damage', () => {
    expect(xpForDamage(0)).toBe(0);
    expect(xpForDamage(-50)).toBe(0);
  });

  it('is a function of damage alone, not of the outcome', () => {
    // The load-bearing property: XP does not consult whether the boss fell, so a
    // battle that ends with it standing still pays. There is no argument here
    // through which an outcome could be passed.
    expect(xpForDamage(1000)).toBe(Math.round(1000 * XP_PER_DAMAGE));
  });

  it('rises with damage dealt', () => {
    expect(xpForDamage(2000)).toBeGreaterThan(xpForDamage(1000));
  });
});
