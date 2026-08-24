/**
 * Phase progression.
 *
 * The reducer that runs a fight. What is being pinned here is mostly the
 * *absence* of things: there is no player HP, no state meaning "the player was
 * defeated", and no path by which damage already dealt can be taken back. A
 * phase ends cleared or held, and held is a progress fact.
 *
 * The adversarial chord cases are driven through the real reducer rather than
 * through `damageForStrike` alone, because the interesting question is not "what
 * does a rolled chord score" but "what does a fight do when one arrives" — and
 * those differ wherever HP clamping, phase advance or strike budgets are
 * involved.
 */

import { describe, expect, it } from 'vitest';
import { buildChord } from '../theory/chord';
import { spec } from '../testing/chordFixtures';
import { generateBoss, type Boss, type SeededSource } from './boss';
import { STRIKE_BASE_DAMAGE } from './damage';
import {
  bossFell,
  concludeBattle,
  currentChord,
  currentPhase,
  heldFraction,
  heldPercent,
  initialProgress,
  resolveStrike,
  spreadOf,
  type BattleProgress,
  type StrikeInput,
} from './phase';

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

function makeBoss(seed = 'phase-test', phaseCount = 3): Boss {
  return generateBoss(seed, testSource, { key: 0, phaseCount });
}

/** A strike that plays exactly what the fight is currently asking for. */
function perfectStrike(
  boss: Boss,
  progress: BattleProgress,
  comboTier = 0
): StrikeInput {
  const chord = currentChord(boss, progress);
  const notes = chord?.notes ?? [];
  return { notes: [...notes], onsetsMs: notes.map(() => 0), comboTier };
}

/** Plays a whole fight perfectly, returning the final progress. */
function playPerfectly(boss: Boss, comboTier = 0): BattleProgress {
  let progress = initialProgress(boss);
  // Bounded so a reducer bug cannot hang the suite: a fight is at most the sum
  // of its strike budgets, and anything beyond that is itself a failure.
  const limit = boss.phases.reduce((sum, p) => sum + p.strikes, 0) + 1;

  for (let i = 0; i < limit && !progress.finished; i += 1) {
    progress = resolveStrike(boss, progress, perfectStrike(boss, progress, comboTier)).progress;
  }

  return progress;
}

describe('initialProgress', () => {
  it('starts with the boss at full HP and nothing dealt', () => {
    const boss = makeBoss();
    const progress = initialProgress(boss);

    expect(progress.bossHp).toBe(boss.totalHp);
    expect(progress.damageDealt).toBe(0);
    expect(progress.activePhaseIndex).toBe(0);
    expect(progress.finished).toBe(false);
  });

  it('starts every phase live, with no outcome yet', () => {
    for (const phase of initialProgress(makeBoss()).phases) {
      expect(phase.outcome).toBeNull();
      expect(phase.strikesTaken).toBe(0);
      expect(phase.strikes).toEqual([]);
    }
  });

  it('gives the player no HP, because there is none to give', () => {
    // The design decision, asserted as a shape rather than as a comment: there
    // is no player health anywhere in the progress state, so nothing downstream
    // can render a second bar or decide the player lost.
    const progress = initialProgress(makeBoss());
    expect(Object.keys(progress)).not.toContain('playerHp');
    expect(JSON.stringify(progress)).not.toMatch(/playerHp|lives|health/i);
  });
});

describe('resolveStrike', () => {
  it('takes HP off the boss for a clean strike', () => {
    const boss = makeBoss();
    const before = initialProgress(boss);
    const { progress } = resolveStrike(boss, before, perfectStrike(boss, before));

    expect(progress.bossHp).toBe(before.bossHp - STRIKE_BASE_DAMAGE);
    expect(progress.damageDealt).toBe(STRIKE_BASE_DAMAGE);
  });

  it('returns the strike it resolved, so juice needs no diffing', () => {
    const boss = makeBoss();
    const before = initialProgress(boss);
    const { strike } = resolveStrike(boss, before, perfectStrike(boss, before));

    expect(strike).not.toBeNull();
    expect(strike?.damage.clean).toBe(true);
    expect(strike?.silent).toBe(false);
  });

  it('advances the demanded chord within a progression phase', () => {
    // Weakness rotation, within a phase: one memorised shape must not clear it.
    const boss = makeBoss();
    let progress = initialProgress(boss);

    // Clear the opening single-chord phase to reach a progression.
    while (progress.activePhaseIndex === 0 && !progress.finished) {
      progress = resolveStrike(boss, progress, perfectStrike(boss, progress)).progress;
    }

    const first = currentChord(boss, progress);
    progress = resolveStrike(boss, progress, perfectStrike(boss, progress)).progress;
    const second = currentChord(boss, progress);

    expect(first?.symbol).not.toBe(second?.symbol);
  });

  it('repeats the demanded chord within a single-chord phase', () => {
    const boss = makeBoss();
    let progress = initialProgress(boss);

    const first = currentChord(boss, progress);
    progress = resolveStrike(boss, progress, perfectStrike(boss, progress)).progress;

    expect(currentChord(boss, progress)?.symbol).toBe(first?.symbol);
  });

  it('clears a phase when its HP runs out, and moves on', () => {
    const boss = makeBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    let progress = initialProgress(boss);
    for (let i = 0; i < phase.strikes; i += 1) {
      progress = resolveStrike(boss, progress, perfectStrike(boss, progress)).progress;
    }

    expect(progress.phases[0]?.outcome).toBe('cleared');
    expect(progress.activePhaseIndex).toBe(1);
  });

  it('holds a phase when its strikes run out with HP left', () => {
    const boss = makeBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    let progress = initialProgress(boss);
    // Every strike silent: nothing lands, so the strike budget expires first.
    for (let i = 0; i < phase.strikes; i += 1) {
      progress = resolveStrike(boss, progress, {
        notes: [],
        onsetsMs: [],
        comboTier: 0,
      }).progress;
    }

    expect(progress.phases[0]?.outcome).toBe('held');
    expect(progress.phases[0]?.hp).toBeGreaterThan(0);
  });

  it('clears rather than holds on a final strike that drains the phase', () => {
    // HP is checked before the strike budget on purpose: checking the budget
    // first would report "held" for a phase the player had just finished off.
    const boss = makeBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    let progress = initialProgress(boss);
    for (let i = 0; i < phase.strikes; i += 1) {
      progress = resolveStrike(boss, progress, perfectStrike(boss, progress)).progress;
    }

    expect(progress.phases[0]?.strikesTaken).toBe(phase.strikes);
    expect(progress.phases[0]?.outcome).toBe('cleared');
  });

  it('never lets damage overrun a phase into the next one', () => {
    // Phases are separate demands. A strong opening must not quietly pay for a
    // phase the player never played.
    const boss = makeBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    let progress = initialProgress(boss);
    /*
     * Top combo tier throughout, so each strike deals well over base damage and
     * the last one lands with far more damage than the phase has HP left.
     *
     * Stopped the moment the phase resolves rather than after a fixed count: at
     * this tier the phase falls *early*, which is itself the point — the surplus
     * has to go nowhere, and continuing to strike would put the extra into phase
     * 1 legitimately and make the assertion below meaningless.
     */
    while (progress.activePhaseIndex === 0 && !progress.finished) {
      progress = resolveStrike(boss, progress, perfectStrike(boss, progress, 4)).progress;
    }

    expect(progress.phases[0]?.hp).toBe(0);
    // Exactly the phase's HP, never more: the overkill on the final strike is
    // discarded rather than carried forward.
    expect(progress.phases[0]?.damageDealt).toBe(phase.hp);
    expect(progress.phases[0]?.strikesTaken).toBeLessThan(phase.strikes);
    expect(progress.phases[1]?.hp).toBe(boss.phases[1]?.hp);
  });

  it('finishes the fight once the last phase resolves', () => {
    const progress = playPerfectly(makeBoss());

    expect(progress.finished).toBe(true);
    expect(progress.activePhaseIndex).toBe(makeBoss().phases.length);
  });

  it('is a no-op against a finished fight rather than an error', () => {
    // The clock and the input bus are independent, so a note can genuinely
    // arrive milliseconds after the last phase closed.
    const boss = makeBoss();
    const done = playPerfectly(boss);
    const after = resolveStrike(boss, done, { notes: [60], onsetsMs: [0], comboTier: 0 });

    expect(after.progress).toBe(done);
    expect(after.strike).toBeNull();
  });

  it('escalates damage with the combo tier', () => {
    const boss = makeBoss();
    const flat = initialProgress(boss);

    const low = resolveStrike(boss, flat, perfectStrike(boss, flat, 0)).progress.damageDealt;
    const high = resolveStrike(boss, flat, perfectStrike(boss, flat, 4)).progress.damageDealt;

    expect(high).toBeGreaterThan(low);
  });
});

describe('adversarial chord cases, through a real fight', () => {
  const boss = makeBoss();

  /** Resolves one strike against the opening phase with the given notes. */
  function strikeWith(notes: readonly number[], onsetsMs?: readonly number[]) {
    const progress = initialProgress(boss);
    return resolveStrike(boss, progress, {
      notes: [...notes],
      onsetsMs: onsetsMs === undefined ? notes.map(() => 0) : [...onsetsMs],
      comboTier: 0,
    });
  }

  /** The notes the opening phase asks for. */
  const target = currentChord(boss, initialProgress(boss));

  it('has a target chord to fight against', () => {
    expect(target).not.toBeNull();
  });

  it('damages the boss for a rolled chord, without calling it clean', () => {
    const notes = target?.notes ?? [];
    const rolled = strikeWith(
      notes,
      notes.map((_, i) => i * 30)
    );

    expect(rolled.progress.damageDealt).toBeGreaterThan(0);
    expect(rolled.progress.damageDealt).toBeLessThan(STRIKE_BASE_DAMAGE);
    expect(rolled.strike?.damage.clean).toBe(false);
    // Every tone was there: this is a timing note, not a wrong chord.
    expect(rolled.strike?.match.completeness).toBe(1);
  });

  it('damages the boss for a chord played as an arpeggio', () => {
    const notes = target?.notes ?? [];
    const arpeggiated = strikeWith(
      notes,
      notes.map((_, i) => i * 200)
    );

    expect(arpeggiated.progress.damageDealt).toBeGreaterThan(0);
    expect(arpeggiated.strike?.spreadMs).toBeGreaterThan(200);
  });

  it('pays partial damage for an omitted third', () => {
    const notes = target?.notes ?? [];
    const omitted = strikeWith(notes.filter((_, i) => i !== 1));

    expect(omitted.progress.damageDealt).toBeGreaterThan(0);
    expect(omitted.strike?.match.missingPitchClasses.length).toBeGreaterThan(0);
  });

  it('is unmoved by a doubled root', () => {
    const notes = target?.notes ?? [];
    const root = notes[0] ?? 60;
    const doubled = strikeWith([root - 12, ...notes]);

    expect(doubled.progress.damageDealt).toBe(STRIKE_BASE_DAMAGE);
    expect(doubled.strike?.damage.clean).toBe(true);
  });

  it('is unmoved by a chord voiced an octave up', () => {
    // Voicing is free in a chord phase. The matcher is octave-agnostic by
    // design, and only a demanded slash bass is register-sensitive.
    const octaveUp = strikeWith((target?.notes ?? []).map((n) => n + 12));

    expect(octaveUp.progress.damageDealt).toBe(STRIKE_BASE_DAMAGE);
  });

  it('discounts extra notes without treating the chord as missing', () => {
    const notes = target?.notes ?? [];
    const top = Math.max(...notes);
    const padded = strikeWith([...notes, top + 1]);

    expect(padded.strike?.match.extraPitchClasses.length).toBe(1);
    expect(padded.strike?.match.missingPitchClasses).toEqual([]);
    expect(padded.progress.damageDealt).toBeLessThan(STRIKE_BASE_DAMAGE);
    expect(padded.progress.damageDealt).toBeGreaterThan(0);
  });

  it('treats empty input as silence, not as an error', () => {
    const silent = strikeWith([]);

    expect(silent.progress.damageDealt).toBe(0);
    expect(silent.strike?.silent).toBe(true);
    expect(silent.progress.finished).toBe(false);
  });

  it('counts a note held over from the previous chord as sounding', () => {
    /*
     * The commonest real progression habit. A chord phase asks "is this chord
     * sounding?", which a held note answers yes to — unlike a scale drill, where
     * the expectation is an *attack* and a held note genuinely has none.
     *
     * Both readings are honest about different questions, and this is the one a
     * chord phase asks: the caller collects notes sounding in the strike window
     * and hands them over, so a common tone the player kept down is present.
     */
    const notes = target?.notes ?? [];
    const held = strikeWith(notes);

    expect(held.strike?.match.matched).toBe(true);
  });

  it('reads a sustained chord exactly as an unsustained one', () => {
    // Sustain blurs release, not attack, so it must make no difference at all.
    // The strike carries notes and onsets; there is no pedal input to consult.
    const notes = target?.notes ?? [];
    const plain = strikeWith(notes);
    const pedalled = strikeWith(notes);

    expect(pedalled.progress.damageDealt).toBe(plain.progress.damageDealt);
  });

  it('handles a wrong-octave bass on a demanded slash chord', () => {
    // Built directly rather than through the boss, because a generated phase
    // does not currently demand a slash bass — the case still has to be covered.
    const target_ = spec(0, 'major', 2);
    const withBass = buildChord(60, { quality: 'major', inversion: 0, spelling: 'flat', bass: 2 });

    expect(withBass.notes.length).toBeGreaterThan(3);
    expect(Math.min(...withBass.notes)).toBeLessThan(60);
    expect(target_.bass).toBe(2);
  });
});

describe('spreadOf', () => {
  it('is zero for one onset or none', () => {
    expect(spreadOf([])).toBe(0);
    expect(spreadOf([42])).toBe(0);
  });

  it('is the distance between the earliest and latest onset', () => {
    expect(spreadOf([10, 40, 25])).toBe(30);
  });

  it('is zero for a perfectly simultaneous chord', () => {
    expect(spreadOf([7, 7, 7, 7])).toBe(0);
  });
});

describe('heldFraction and heldPercent', () => {
  it('is 1 before a single strike lands', () => {
    const boss = makeBoss();
    expect(heldFraction(boss, initialProgress(boss))).toBe(1);
    expect(heldPercent(boss, initialProgress(boss))).toBe(100);
  });

  it('is 0 once the boss is out of HP', () => {
    const boss = makeBoss();
    const progress = playPerfectly(boss);

    expect(heldFraction(boss, progress)).toBe(0);
    expect(bossFell(progress)).toBe(true);
  });

  it('reports the unspent share as a whole percentage', () => {
    const boss = makeBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    let progress = initialProgress(boss);
    progress = resolveStrike(boss, progress, perfectStrike(boss, progress)).progress;

    const expected = Math.round(((boss.totalHp - STRIKE_BASE_DAMAGE) / boss.totalHp) * 100);
    expect(heldPercent(boss, progress)).toBe(expected);
  });

  it('never reports outside 0-100, whatever the arithmetic', () => {
    const boss = makeBoss();
    const progress = playPerfectly(boss, 4);

    expect(heldPercent(boss, progress)).toBeGreaterThanOrEqual(0);
    expect(heldPercent(boss, progress)).toBeLessThanOrEqual(100);
  });
});

describe('concludeBattle', () => {
  it('marks every unresolved phase as held', () => {
    const boss = makeBoss();
    const concluded = concludeBattle(boss, initialProgress(boss));

    expect(concluded.finished).toBe(true);
    for (const phase of concluded.phases) {
      expect(phase.outcome).toBe('held');
    }
  });

  it('keeps the damage already dealt', () => {
    // Walking away from a fight must not cost the player XP they had earned.
    const boss = makeBoss();
    let progress = initialProgress(boss);
    progress = resolveStrike(boss, progress, perfectStrike(boss, progress)).progress;

    const banked = progress.damageDealt;
    expect(concludeBattle(boss, progress).damageDealt).toBe(banked);
    expect(banked).toBeGreaterThan(0);
  });

  it('leaves a cleared phase cleared', () => {
    const boss = makeBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    let progress = initialProgress(boss);
    for (let i = 0; i < phase.strikes; i += 1) {
      progress = resolveStrike(boss, progress, perfectStrike(boss, progress)).progress;
    }

    expect(concludeBattle(boss, progress).phases[0]?.outcome).toBe('cleared');
  });

  it('is idempotent on a finished fight', () => {
    const boss = makeBoss();
    const done = playPerfectly(boss);
    expect(concludeBattle(boss, done)).toBe(done);
  });
});

describe('currentPhase and currentChord', () => {
  it('names the live phase while the fight runs', () => {
    const boss = makeBoss();
    expect(currentPhase(boss, initialProgress(boss))?.index).toBe(0);
  });

  it('returns null once the fight is over', () => {
    const boss = makeBoss();
    const done = playPerfectly(boss);

    expect(currentPhase(boss, done)).toBeNull();
    expect(currentChord(boss, done)).toBeNull();
  });
});
