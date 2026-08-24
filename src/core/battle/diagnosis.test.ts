/**
 * The diagnosis card.
 *
 * Two claims are under test.
 *
 * **The copy fence.** Every string the end screen shows is generated in
 * `diagnosis.ts`, so the vocabulary rule is enforceable here rather than by
 * review of a screen. The fence is run over a spread of seeds and over every
 * outcome — boss down, boss held, silent fight, empty fight — because the
 * failure mode is a plausible sentence arriving later from someone reaching for
 * the obvious word. It is not merely a tone rule: there is no lose condition in
 * the mechanics, so defeat vocabulary would be describing something that does
 * not exist.
 *
 * **The diagnosis is specific.** "The ii-V-I phase held: your Dm7 landed clean,
 * the G7 arrived spread" is the standard the design sets, and a card that said
 * only "that phase held" would not be the spaced-repetition mechanism firing —
 * it would be a fail screen with better manners.
 */

import { describe, expect, it } from 'vitest';
import { generateBoss, type Boss, type SeededSource } from './boss';
import {
  currentChord,
  initialProgress,
  resolveStrike,
  type BattleProgress,
} from './phase';
import { diagnose, findResistance } from './diagnosis';

/** Deterministic source, local to core. See the note in `boss.test.ts`. */
const testSource: SeededSource = (seed) => {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return () => {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    return ((hash >>> 0) % 100000) / 100000;
  };
};

function makeBoss(seed = 'diagnosis', phaseCount = 3): Boss {
  return generateBoss(seed, testSource, { key: 0, phaseCount });
}

/**
 * Vocabulary the diagnosis may never use.
 *
 * `\b` boundaries throughout, so "unfinished" is not caught by "finished" and a
 * legitimate word is not banned for containing a banned one.
 */
const SHAMING = /\b(fail|failed|failure|lose|loses|lost|defeat|defeated|game over|you died)\b/i;

/** Every string a diagnosis puts on screen. */
function allCopy(diagnosis: ReturnType<typeof diagnose>): string {
  return [diagnosis.headline, diagnosis.detail, diagnosis.practiceLabel ?? ''].join(' ');
}

/** Plays a fight to the end with a strike builder. */
function playFight(
  boss: Boss,
  strikeFor: (boss: Boss, progress: BattleProgress) => {
    notes: number[];
    onsetsMs: number[];
    comboTier: number;
  }
): BattleProgress {
  let progress = initialProgress(boss);
  const limit = boss.phases.reduce((sum, p) => sum + p.strikes, 0) + 1;

  for (let i = 0; i < limit && !progress.finished; i += 1) {
    progress = resolveStrike(boss, progress, strikeFor(boss, progress)).progress;
  }

  return progress;
}

/** Plays every chord exactly as demanded. */
function perfect(boss: Boss, progress: BattleProgress) {
  const notes = currentChord(boss, progress)?.notes ?? [];
  return { notes: [...notes], onsetsMs: notes.map(() => 0), comboTier: 0 };
}

/** Plays every chord correctly but badly rolled. */
function rolled(boss: Boss, progress: BattleProgress) {
  const notes = currentChord(boss, progress)?.notes ?? [];
  return { notes: [...notes], onsetsMs: notes.map((_, i) => i * 90), comboTier: 0 };
}

/** Plays nothing at all. */
function silent() {
  return { notes: [] as number[], onsetsMs: [] as number[], comboTier: 0 };
}

/** Plays only the root of every chord. */
function rootOnly(boss: Boss, progress: BattleProgress) {
  const notes = currentChord(boss, progress)?.notes ?? [];
  const root = notes[0];
  return {
    notes: root === undefined ? [] : [root],
    onsetsMs: root === undefined ? [] : [0],
    comboTier: 0,
  };
}

describe('the copy fence', () => {
  const seeds = ['a', 'b', 'chrome-cadence', 'neon-turnaround', 'static-refrain', 'x', '42'];

  it('never uses defeat vocabulary when the boss holds', () => {
    for (const seed of seeds) {
      const boss = makeBoss(seed);
      const copy = allCopy(diagnose(boss, playFight(boss, silent)));
      expect(copy).not.toMatch(SHAMING);
    }
  });

  it('never uses defeat vocabulary when the boss falls', () => {
    for (const seed of seeds) {
      const boss = makeBoss(seed);
      const copy = allCopy(diagnose(boss, playFight(boss, perfect)));
      expect(copy).not.toMatch(SHAMING);
    }
  });

  it('never uses defeat vocabulary for any kind of resistance', () => {
    // Each strategy exercises a different branch of the coaching sentence, and
    // each branch is a place the wrong word could be typed.
    for (const play of [rolled, rootOnly, silent]) {
      for (const seed of seeds) {
        const boss = makeBoss(seed);
        expect(allCopy(diagnose(boss, playFight(boss, play)))).not.toMatch(SHAMING);
      }
    }
  });

  it('uses no staff-notation vocabulary', () => {
    for (const seed of seeds) {
      const boss = makeBoss(seed);
      for (const play of [perfect, rolled, silent, rootOnly]) {
        expect(allCopy(diagnose(boss, playFight(boss, play)))).not.toMatch(
          /\b(stave|staff|treble|bass clef|clef|sheet music)\b/i
        );
      }
    }
  });

  it('never implies the app saw which finger was used', () => {
    for (const seed of seeds) {
      const boss = makeBoss(seed);
      expect(allCopy(diagnose(boss, playFight(boss, rolled)))).not.toMatch(/\bfinger/i);
    }
  });

  it('spells B-flat as Bb, never as H', () => {
    for (const key of [0, 2, 5, 7, 10]) {
      const boss = generateBoss('spelling', testSource, { key, phaseCount: 3 });
      expect(allCopy(diagnose(boss, playFight(boss, rolled)))).not.toMatch(/\bH\b/);
    }
  });

  it('uses the permitted vocabulary when the boss holds', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, silent));

    expect(diagnosis.headline).toMatch(/\bheld\b/i);
  });
});

describe('unspent HP is reported as a progress fact', () => {
  it('names the percentage still standing rather than a verdict', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, silent));

    expect(diagnosis.heldPercent).toBe(100);
    expect(diagnosis.headline).toContain('100%');
    expect(diagnosis.bossFell).toBe(false);
  });

  it('reports the boss down when it runs out of HP', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, perfect));

    expect(diagnosis.bossFell).toBe(true);
    expect(diagnosis.heldPercent).toBe(0);
    expect(diagnosis.phaseThatHeld).toBeNull();
  });

  it('says plainly that damage banks, whatever the outcome', () => {
    // The sentence that stops the clock running out from reading as a loss.
    for (const play of [perfect, rolled, silent]) {
      const boss = makeBoss();
      expect(diagnose(boss, playFight(boss, play)).detail).toMatch(/banked as XP/i);
    }
  });

  it('carries the damage dealt even when every phase held', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, rolled));

    expect(diagnosis.damageDealt).toBeGreaterThan(0);
    expect(diagnosis.bossFell).toBe(false);
  });

  it('reports zero damage for a silent fight without erroring', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, silent));

    expect(diagnosis.damageDealt).toBe(0);
    expect(diagnosis.detail.length).toBeGreaterThan(0);
  });
});

describe('naming what resisted', () => {
  it('names the first phase that held, not a ranking of them', () => {
    // The fight is ordered, and the player is owed the thing that stopped them.
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, silent));

    expect(diagnosis.phaseThatHeld?.index).toBe(0);
  });

  it('names a specific chord to take into the Workshop', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, rolled));

    expect(diagnosis.resistance).not.toBeNull();
    expect(diagnosis.practiceLabel).toContain(diagnosis.resistance?.chord.symbol ?? '');
  });

  it('reads a correct but loose chord as spread, not as unknown', () => {
    // Every tone was there. Saying the chord was missing would be untrue, and
    // it would send the player to practise something they can already play.
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, rolled));

    expect(diagnosis.resistance?.kind).toBe('spread');
    expect(diagnosis.resistance?.meanCompleteness).toBe(1);
    expect(diagnosis.detail).toMatch(/arrived spread/i);
  });

  it('reads a partly-played chord as incomplete', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, rootOnly));

    expect(diagnosis.resistance?.kind).toBe('incomplete');
    expect(diagnosis.resistance?.meanCompleteness).toBeLessThan(1);
  });

  it('reads a fight with no notes at all as silent', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, silent));

    expect(diagnosis.resistance?.kind).toBe('silent');
    expect(diagnosis.detail).toMatch(/unfinished|did not get played/i);
  });

  it('offers no practice room when the boss fell', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, perfect));

    expect(diagnosis.resistance).toBeNull();
    expect(diagnosis.practiceLabel).toBeNull();
  });

  it('mentions the spread in milliseconds, so the note is actionable', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, rolled));

    expect(diagnosis.detail).toMatch(/\d+ ms/);
  });

  it('names the phase that held by its own name', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, playFight(boss, rolled));

    expect(diagnosis.detail).toContain(diagnosis.phaseThatHeld?.name ?? '');
  });
});

describe('naming what landed', () => {
  it('credits the chords that landed clean before naming the one that did not', () => {
    /*
     * The design's own example is "your Dm7 landed clean, the G7 arrived
     * spread". Built directly: the fight is played so that the first chord of a
     * progression phase lands perfectly and the rest arrive rolled.
     */
    const boss = makeBoss('mixed', 3);
    let progress = initialProgress(boss);

    // Clear the opening single-chord phase.
    while (progress.activePhaseIndex === 0 && !progress.finished) {
      progress = resolveStrike(boss, progress, perfect(boss, progress)).progress;
    }

    // In the progression phase, play the first chord clean and roll the others.
    while (progress.activePhaseIndex === 1 && !progress.finished) {
      const phase = boss.phases[1];
      const chord = currentChord(boss, progress);
      const isFirst = chord?.symbol === phase?.chords[0]?.symbol;
      progress = resolveStrike(
        boss,
        progress,
        isFirst ? perfect(boss, progress) : rolled(boss, progress)
      ).progress;
    }

    const diagnosis = diagnose(boss, progress);

    if (diagnosis.phaseThatHeld?.index === 1) {
      expect(diagnosis.landedChords.length).toBeGreaterThan(0);
      expect(diagnosis.detail).toMatch(/landed clean/i);
      // The chord credited must not also be the one being sent to the Workshop.
      const resisted = diagnosis.resistance?.chord.symbol;
      expect(diagnosis.landedChords.map((c) => c.symbol)).not.toContain(resisted);
    }
  });
});

describe('findResistance', () => {
  it('returns null for a phase in which everything landed', () => {
    const boss = makeBoss();
    let progress = initialProgress(boss);

    while (progress.activePhaseIndex === 0 && !progress.finished) {
      progress = resolveStrike(boss, progress, perfect(boss, progress)).progress;
    }

    const phase = progress.phases[0];
    if (phase === undefined) throw new Error('no phase');
    expect(findResistance(phase)).toBeNull();
  });

  it('returns null for a phase with no strikes yet', () => {
    const phase = initialProgress(makeBoss()).phases[0];
    if (phase === undefined) throw new Error('no phase');
    expect(findResistance(phase)).toBeNull();
  });

  it('counts how many times the phase asked for the resisting chord', () => {
    const boss = makeBoss();
    const progress = playFight(boss, rolled);
    const held = progress.phases.find((p) => p.outcome === 'held');
    if (held === undefined) throw new Error('no held phase');

    expect(findResistance(held)?.attempts).toBeGreaterThan(0);
  });
});

describe('total on degenerate input', () => {
  it('produces a card for a fight that never started', () => {
    const boss = makeBoss();
    const diagnosis = diagnose(boss, initialProgress(boss));

    expect(diagnosis.headline.length).toBeGreaterThan(0);
    expect(diagnosis.detail.length).toBeGreaterThan(0);
    expect(allCopy(diagnosis)).not.toMatch(SHAMING);
  });

  it('produces a card for a single-phase boss', () => {
    const boss = makeBoss('single', 1);
    const diagnosis = diagnose(boss, playFight(boss, silent));

    expect(diagnosis.phaseThatHeld?.index).toBe(0);
    expect(allCopy(diagnosis)).not.toMatch(SHAMING);
  });
});
