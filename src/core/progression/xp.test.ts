import { describe, expect, it } from 'vitest';
import {
  BASE_XP,
  MAX_STREAK_MULTIPLIER,
  awardXp,
  comboBonus,
  difficultyMultiplierForRung,
  gradeAtLeast,
  levelForXp,
  levelProgress,
  streakMultiplier,
  xpForLevel,
} from './xp';

describe('streakMultiplier', () => {
  it('starts at 1 with no streak', () => {
    expect(streakMultiplier(0)).toBe(1);
    expect(streakMultiplier(-5)).toBe(1);
  });

  it('adds 5% per streak day', () => {
    expect(streakMultiplier(1)).toBeCloseTo(1.05, 10);
    expect(streakMultiplier(10)).toBeCloseTo(1.5, 10);
  });

  it('caps so a long streak cannot trivialise progression', () => {
    expect(streakMultiplier(30)).toBe(MAX_STREAK_MULTIPLIER);
    expect(streakMultiplier(3650)).toBe(MAX_STREAK_MULTIPLIER);
  });

  it('increases monotonically up to the cap', () => {
    for (let d = 1; d < 60; d += 1) {
      expect(streakMultiplier(d)).toBeGreaterThanOrEqual(streakMultiplier(d - 1));
    }
  });
});

describe('comboBonus', () => {
  it('gives no bonus below the first tier', () => {
    expect(comboBonus(0)).toBe(1);
    expect(comboBonus(9)).toBe(1);
  });

  it('rewards the published combo tiers', () => {
    expect(comboBonus(10)).toBe(1.05);
    expect(comboBonus(25)).toBe(1.15);
    expect(comboBonus(50)).toBe(1.3);
    expect(comboBonus(100)).toBe(1.5);
    expect(comboBonus(500)).toBe(1.5);
  });

  it('never decreases as combo rises', () => {
    for (let c = 1; c < 150; c += 1) {
      expect(comboBonus(c)).toBeGreaterThanOrEqual(comboBonus(c - 1));
    }
  });
});

describe('awardXp', () => {
  const base = { composite: 100, maxCombo: 0, streakDays: 0, difficultyMultiplier: 1 };

  it('awards base XP for a flawless pass with no bonuses', () => {
    expect(awardXp(base).total).toBe(BASE_XP);
  });

  it('scales with performance rather than being all-or-nothing', () => {
    // A C-grade pass still earns something: the practice still happened.
    expect(awardXp({ ...base, composite: 75 }).total).toBe(75);
    expect(awardXp({ ...base, composite: 50 }).total).toBe(50);
  });

  it('awards nothing for a zero composite', () => {
    expect(awardXp({ ...base, composite: 0 }).total).toBe(0);
  });

  it('never awards negative XP', () => {
    expect(awardXp({ ...base, composite: -50 }).total).toBe(0);
  });

  it('compounds difficulty, combo and streak', () => {
    const result = awardXp({
      composite: 100,
      maxCombo: 50,
      streakDays: 10,
      difficultyMultiplier: 2,
    });
    // 100 * 2 * 1.0 * 1.3 * 1.5
    expect(result.total).toBe(390);
  });

  it('exposes the full breakdown for the results card', () => {
    const result = awardXp({
      composite: 90,
      maxCombo: 25,
      streakDays: 4,
      difficultyMultiplier: 1.5,
    });
    expect(result.base).toBe(BASE_XP);
    expect(result.difficultyMultiplier).toBe(1.5);
    expect(result.performanceFactor).toBeCloseTo(0.9, 10);
    expect(result.comboBonus).toBe(1.15);
    expect(result.streakMultiplier).toBeCloseTo(1.2, 10);
  });

  it('applies the daily challenge bonus', () => {
    const plain = awardXp(base);
    const bonused = awardXp({ ...base, dailyChallengeBonus: 2 });
    expect(bonused.total).toBe(plain.total * 2);
  });

  it('returns whole numbers', () => {
    const result = awardXp({
      composite: 83.7,
      maxCombo: 13,
      streakDays: 7,
      difficultyMultiplier: 1.35,
    });
    expect(Number.isInteger(result.total)).toBe(true);
  });
});

describe('difficultyMultiplierForRung', () => {
  it('starts at 1 for the easiest rung', () => {
    expect(difficultyMultiplierForRung(0)).toBe(1);
  });

  it('rises towards the top of the ladder', () => {
    expect(difficultyMultiplierForRung(34)).toBeCloseTo(2.7, 10);
  });

  it('increases monotonically', () => {
    for (let i = 1; i < 35; i += 1) {
      expect(difficultyMultiplierForRung(i)).toBeGreaterThan(difficultyMultiplierForRung(i - 1));
    }
  });

  it('clamps out-of-range input', () => {
    expect(difficultyMultiplierForRung(-5)).toBe(1);
    expect(difficultyMultiplierForRung(999)).toBeCloseTo(2.7, 10);
  });

  it('makes climbing always beat farming the bottom rung', () => {
    const bottom = awardXp({
      composite: 100,
      maxCombo: 0,
      streakDays: 0,
      difficultyMultiplier: difficultyMultiplierForRung(0),
    });
    const top = awardXp({
      composite: 100,
      maxCombo: 0,
      streakDays: 0,
      difficultyMultiplier: difficultyMultiplierForRung(34),
    });
    expect(top.total).toBeGreaterThan(bottom.total);
  });
});

describe('levels', () => {
  it('starts the player at level 1 with no XP', () => {
    expect(levelForXp(0)).toBe(1);
    expect(xpForLevel(1)).toBe(0);
  });

  it('requires increasing XP for each level', () => {
    for (let level = 2; level < 40; level += 1) {
      const gap = xpForLevel(level) - xpForLevel(level - 1);
      const previousGap = xpForLevel(level - 1) - xpForLevel(level - 2);
      if (level > 2) expect(gap).toBeGreaterThan(previousGap);
    }
  });

  it('agrees with itself: levelForXp inverts xpForLevel', () => {
    for (let level = 1; level < 40; level += 1) {
      expect(levelForXp(xpForLevel(level))).toBe(level);
      expect(levelForXp(xpForLevel(level) - 1)).toBe(Math.max(1, level - 1));
    }
  });

  it('keeps early levels quick to reach', () => {
    // Motivating at the start: level 2 within a couple of good sessions.
    expect(xpForLevel(2)).toBeLessThanOrEqual(500);
  });

  it('reports progress towards the next level', () => {
    const atFloor = levelProgress(xpForLevel(5));
    expect(atFloor.level).toBe(5);
    expect(atFloor.xpIntoLevel).toBe(0);
    expect(atFloor.fraction).toBe(0);

    const halfway = levelProgress(xpForLevel(5) + (xpForLevel(6) - xpForLevel(5)) / 2);
    expect(halfway.level).toBe(5);
    expect(halfway.fraction).toBeCloseTo(0.5, 10);
  });

  it('keeps the progress fraction within 0-1', () => {
    for (const xp of [0, 1, 250, 5000, 100_000, 1_000_000]) {
      const progress = levelProgress(xp);
      expect(progress.fraction).toBeGreaterThanOrEqual(0);
      expect(progress.fraction).toBeLessThan(1);
    }
  });

  it('treats negative XP as level 1', () => {
    expect(levelForXp(-100)).toBe(1);
  });
});

describe('gradeAtLeast', () => {
  it('ranks S above A above B above C above D', () => {
    expect(gradeAtLeast('S', 'A')).toBe(true);
    expect(gradeAtLeast('A', 'A')).toBe(true);
    expect(gradeAtLeast('B', 'A')).toBe(false);
    expect(gradeAtLeast('D', 'C')).toBe(false);
    expect(gradeAtLeast('C', 'D')).toBe(true);
  });
});
