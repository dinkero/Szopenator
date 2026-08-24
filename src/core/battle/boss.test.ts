/**
 * Boss generation.
 *
 * The headline property is **seeded reproducibility**: the same seed must yield
 * identical phases, identical chords and identical HP. It is a definition-of-done
 * item because a boss the player can return to and get better at is only a place
 * if it does not move, and a fight that re-rolled on entry would make every
 * comparison between two attempts meaningless.
 *
 * The subtler property is **stream independence**. `seededRandom` closes over a
 * single int32, so two concerns drawing from one generator become correlated:
 * the second draw is a deterministic function of the first. Every draw sequence
 * is therefore seeded per purpose, and that is asserted directly rather than
 * inferred from the reproducibility test — which would pass just as happily with
 * every stream shared.
 */

import { describe, expect, it } from 'vitest';
import { pitchClassOf } from '../theory/pitch';
import { chordPitchClasses } from '../theory/chord';
import {
  DEFAULT_PHASE_COUNT,
  chordForStrike,
  generateBoss,
  phaseChordSequence,
  type Boss,
} from './boss';
import { STRIKE_BASE_DAMAGE } from './damage';

/**
 * A deterministic source, local to this test.
 *
 * `seededRandom` lives in `data/drills`, and `src/core/` may not import from a
 * sibling layer — the ESLint rule that enforces core's purity covers its tests
 * too, and rightly: a core test that reached into `data/` would be quietly
 * asserting that the layering does not matter.
 *
 * That is not a gap. `generateBoss` takes its source as an argument precisely so
 * the property under test here is "deterministic given a deterministic source",
 * which any such source demonstrates. That the *real* `seededRandom` is one is
 * asserted in `data/bosses.test.ts`, on the far side of the boundary, where the
 * import is legal.
 */
function testSource(seed: string): () => number {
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
}

function boss(seed: string, options = {}): Boss {
  return generateBoss(seed, testSource, options);
}

describe('generateBoss', () => {
  it('produces the requested number of phases', () => {
    expect(boss('a').phases).toHaveLength(DEFAULT_PHASE_COUNT);
    expect(boss('a', { phaseCount: 5 }).phases).toHaveLength(5);
  });

  it('never produces a fight with no phases', () => {
    // A boss with nothing to demand would render a screen with nothing on it.
    expect(boss('a', { phaseCount: 0 }).phases.length).toBeGreaterThan(0);
    expect(boss('a', { phaseCount: -4 }).phases.length).toBeGreaterThan(0);
  });

  it('honours a forced key', () => {
    for (const tonic of [0, 2, 5, 7, 10]) {
      expect(boss('a', { key: tonic }).key.tonic).toBe(tonic);
    }
  });

  it('gives every phase a dense, ascending index', () => {
    boss('indices', { phaseCount: 4 }).phases.forEach((phase, i) => {
      expect(phase.index).toBe(i);
    });
  });

  it('totals its HP from its phases', () => {
    const fight = boss('hp');
    expect(fight.totalHp).toBe(fight.phases.reduce((sum, p) => sum + p.hp, 0));
  });

  it('sets phase HP to exactly what a clean run of that phase deals', () => {
    // A phase must be clearable by playing it well and only by playing it well.
    // Drawing HP randomly would make some phases arithmetically impossible and
    // others free, with no way for the player to tell which they were in.
    for (const phase of boss('hp').phases) {
      expect(phase.hp).toBe(phase.strikes * STRIKE_BASE_DAMAGE);
    }
  });

  it('asks for more strikes as the fight goes on', () => {
    const phases = boss('escalation', { phaseCount: 4 }).phases;
    for (let i = 1; i < phases.length; i += 1) {
      expect(phases[i]?.strikes ?? 0).toBeGreaterThan(phases[i - 1]?.strikes ?? 0);
    }
  });

  it('picks a tempo well below the ladder ceiling', () => {
    // A boss is a test of vocabulary under pressure, not a tempo test. The
    // chords are the difficulty.
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
      expect(boss(seed).bpm).toBeGreaterThanOrEqual(70);
      expect(boss(seed).bpm).toBeLessThanOrEqual(100);
    }
  });
});

describe('seeded reproducibility', () => {
  /**
   * The strongest form of the claim: two independently generated bosses from
   * one seed are deeply equal, chords and HP included. Serialising and comparing
   * catches a difference anywhere in the structure rather than only in the
   * fields a hand-written assertion happened to name.
   */
  it('yields an identical boss for an identical seed', () => {
    for (const seed of ['chrome-cadence', 'neon-turnaround', 'x', '', '42']) {
      expect(JSON.stringify(boss(seed))).toBe(JSON.stringify(boss(seed)));
    }
  });

  it('yields identical phase chords for an identical seed', () => {
    const a = boss('repeatable', { phaseCount: 4 });
    const b = boss('repeatable', { phaseCount: 4 });

    a.phases.forEach((phase, i) => {
      expect(phase.chords.map((c) => c.symbol)).toEqual(
        b.phases[i]?.chords.map((c) => c.symbol)
      );
      expect(phase.chords.map((c) => [...c.notes])).toEqual(
        b.phases[i]?.chords.map((c) => [...c.notes])
      );
    });
  });

  it('yields identical HP for an identical seed', () => {
    expect(boss('hp-stable').totalHp).toBe(boss('hp-stable').totalHp);
    expect(boss('hp-stable').phases.map((p) => p.hp)).toEqual(
      boss('hp-stable').phases.map((p) => p.hp)
    );
  });

  it('yields different fights for different seeds', () => {
    // Reproducibility is only interesting if the seed does something. Compared
    // across a spread rather than a pair, because two seeds landing on the same
    // draw is not itself a bug.
    const shapes = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((s) =>
      boss(s).phases.map((p) => p.name).join('|')
    );

    expect(new Set(shapes).size).toBeGreaterThan(1);
  });

  it('does not correlate two concerns onto one draw stream', () => {
    /*
     * `seededRandom` returns a closure over one mutable int32, so a generator
     * shared between two concerns makes the second a function of the first.
     * Every draw sequence in `generateBoss` is seeded per purpose.
     *
     * Proven by counting: a source that recorded a repeated seed string would
     * mean two concerns sharing a stream. Every seed handed out must be
     * distinct.
     */
    const seeds: string[] = [];
    const counting = (seed: string): (() => number) => {
      seeds.push(seed);
      return testSource(seed);
    };

    generateBoss('audit', counting, { phaseCount: 4 });

    expect(seeds.length).toBeGreaterThan(1);
    expect(new Set(seeds).size).toBe(seeds.length);
  });

  it('keeps each phase drawing from its own stream', () => {
    // Consequence of the above, stated as the thing that actually matters:
    // lengthening the fight must not change the phases that were already there.
    const three = boss('stable-prefix', { phaseCount: 3 });
    const five = boss('stable-prefix', { phaseCount: 5 });

    three.phases.forEach((phase, i) => {
      expect(five.phases[i]?.name).toBe(phase.name);
      expect(five.phases[i]?.chords.map((c) => c.symbol)).toEqual(
        phase.chords.map((c) => c.symbol)
      );
    });
  });
});

describe('phase content', () => {
  it('opens on a single chord and rotates the demand afterwards', () => {
    // The property that stops one memorised shape from clearing a fight: the
    // opening phase establishes a voicing, and every phase after it changes what
    // is being asked for.
    const fight = boss('rotation', { phaseCount: 4 });

    expect(fight.phases[0]?.kind).toBe('singleChord');
    for (const phase of fight.phases.slice(1)) {
      expect(phase.kind).toBe('progression');
      expect(phase.chords.length).toBeGreaterThan(1);
    }
  });

  it('gives every phase at least one chord', () => {
    for (const seed of ['a', 'b', 'c', 'd']) {
      for (const phase of boss(seed, { phaseCount: 4 }).phases) {
        expect(phase.chords.length).toBeGreaterThan(0);
      }
    }
  });

  it('builds voicings that actually contain the chord it names', () => {
    // The symbol, the spec and the notes are three views of one chord, and a
    // phase that displayed one and demanded another would be unplayable in a way
    // no error message would explain.
    for (const phase of boss('voicings', { phaseCount: 4 }).phases) {
      for (const chord of phase.chords) {
        const expected = new Set(chordPitchClasses(chord.spec.root, chord.spec.quality));
        const sounded = new Set(chord.notes.map(pitchClassOf));
        expect([...expected].every((pc) => sounded.has(pc))).toBe(true);
      }
    }
  });

  it('places voicings in a playable register', () => {
    for (const phase of boss('register', { phaseCount: 4 }).phases) {
      for (const chord of phase.chords) {
        expect(Math.min(...chord.notes)).toBeGreaterThanOrEqual(55);
        expect(Math.max(...chord.notes)).toBeLessThanOrEqual(84);
      }
    }
  });

  it('spells chords with the key\u2019s own preference, never H for B-natural', () => {
    // The repo name is Polish; the note names must not be. `H` would silently
    // corrupt every chord symbol taken from the book.
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
      for (const phase of boss(seed, { phaseCount: 4 }).phases) {
        for (const chord of phase.chords) {
          expect(chord.symbol).not.toMatch(/^H/);
          expect(chord.symbol).toMatch(/^[A-G]/);
        }
      }
    }
  });

  it('spells a flat key with flats', () => {
    // F major: the Bb has no correct spelling-free answer, and `A#` would
    // contradict the key printed above it.
    const symbols = boss('flat-key', { key: 5, phaseCount: 4 }).phases.flatMap((p) =>
      p.chords.map((c) => c.symbol)
    );

    expect(symbols.some((s) => s.startsWith('Bb'))).toBe(true);
    expect(symbols.every((s) => !s.startsWith('A#'))).toBe(true);
  });

  it('uses no staff-notation vocabulary in any generated copy', () => {
    for (const seed of ['a', 'b', 'c', 'd']) {
      for (const phase of boss(seed, { phaseCount: 4 }).phases) {
        expect(phase.demand).not.toMatch(/\b(stave|staff|treble|clef|sheet music)\b/i);
        expect(phase.name).not.toMatch(/\b(stave|staff|treble|clef|sheet music)\b/i);
      }
    }
  });

  it('never implies a phase can see which finger was used', () => {
    for (const seed of ['a', 'b', 'c', 'd']) {
      for (const phase of boss(seed, { phaseCount: 4 }).phases) {
        expect(phase.demand).not.toMatch(/\bfinger/i);
      }
    }
  });

  it('names a numeral for diatonic chords, so the phase transposes', () => {
    // A player who learns "the ii-V-I phase" has learned something that moves to
    // another key; one who learns "the Dm7 phase" has not.
    const progressionPhase = boss('numerals', { phaseCount: 3 }).phases[1];
    expect(progressionPhase?.chords.every((c) => c.numeral !== null)).toBe(true);
  });
});

describe('chordForStrike', () => {
  it('repeats the single chord of an opening phase', () => {
    const phase = boss('single').phases[0];
    if (phase === undefined) throw new Error('no opening phase');

    for (let i = 0; i < phase.strikes; i += 1) {
      expect(chordForStrike(phase, i)?.symbol).toBe(phase.chords[0]?.symbol);
    }
  });

  it('cycles a progression so strikes and chord count need not divide', () => {
    const phase = boss('cycle', { phaseCount: 3 }).phases[1];
    if (phase === undefined) throw new Error('no progression phase');

    const length = phase.chords.length;
    expect(chordForStrike(phase, length)?.symbol).toBe(chordForStrike(phase, 0)?.symbol);
    expect(chordForStrike(phase, length + 1)?.symbol).toBe(chordForStrike(phase, 1)?.symbol);
  });

  it('handles a negative strike index without throwing', () => {
    const phase = boss('negative').phases[0];
    if (phase === undefined) throw new Error('no phase');
    expect(chordForStrike(phase, -1)).not.toBeNull();
  });
});

describe('phaseChordSequence', () => {
  it('produces exactly one chord per strike', () => {
    for (const phase of boss('sequence', { phaseCount: 4 }).phases) {
      expect(phaseChordSequence(phase)).toHaveLength(phase.strikes);
    }
  });

  it('runs a progression in order', () => {
    const phase = boss('order', { phaseCount: 3 }).phases[1];
    if (phase === undefined) throw new Error('no progression phase');

    const sequence = phaseChordSequence(phase);
    phase.chords.forEach((chord, i) => {
      expect(sequence[i]?.symbol).toBe(chord.symbol);
    });
  });
});
