/**
 * The boss roster, and the real seeded source.
 *
 * `core/battle/boss.test.ts` proves that generation is deterministic *given a
 * deterministic source*, using a source local to core — it has to, because the
 * purity rule forbids core from importing `data/`. This file closes the other
 * half on the far side of that boundary: that `seededRandom`, the actual
 * generator the app ships, is such a source, and that a roster entry therefore
 * names the same fight every time it is entered.
 *
 * That matters beyond tidiness. A boss the player can return to and get better
 * at is only a *place* if it does not move; a roster that re-rolled on entry
 * would make every comparison between two attempts meaningless, and the player
 * would have no way to tell whether they had improved or the fight had changed.
 */

import { describe, expect, it } from 'vitest';
import { pitchClassOf } from '../core/theory/pitch';
import { chordPitchClasses } from '../core/theory/chord';
import { STRIKE_BASE_DAMAGE } from '../core/battle/damage';
import {
  BOSSES,
  bossFor,
  bossFromSeed,
  bossSeed,
  defaultBossEntry,
  findBossEntry,
} from './bosses';

describe('the roster', () => {
  it('is not empty', () => {
    expect(BOSSES.length).toBeGreaterThan(0);
  });

  it('gives every entry a unique id', () => {
    const ids = BOSSES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('asks every entry for at least one phase', () => {
    for (const entry of BOSSES) {
      expect(entry.phaseCount).toBeGreaterThan(0);
    }
  });

  it('finds an entry by id, and reports a miss rather than guessing', () => {
    expect(findBossEntry('chrome-cadence')?.id).toBe('chrome-cadence');
    expect(findBossEntry('no-such-boss')).toBeNull();
  });

  it('has a default entry for a player with no history', () => {
    expect(defaultBossEntry().id).toBe(BOSSES[0]?.id);
  });

  it('describes every entry without staff-notation vocabulary', () => {
    for (const entry of BOSSES) {
      expect(entry.summary).not.toMatch(/\b(stave|staff|treble|clef|sheet music)\b/i);
    }
  });

  it('never uses defeat vocabulary in a roster summary', () => {
    // The roster is read before a fight, which is exactly where a "don't lose"
    // framing would arrive first.
    for (const entry of BOSSES) {
      expect(entry.summary).not.toMatch(
        /\b(fail|failed|failure|lose|loses|lost|defeat|defeated|game over|you died)\b/i
      );
    }
  });
});

describe('bossSeed', () => {
  it('namespaces the seed so a boss cannot collide with the daily', () => {
    // `dailyChallenge` seeds from a bare day key. A boss seeded with the same
    // string would draw the identical stream.
    expect(bossSeed('2026-01-15')).not.toBe('2026-01-15');
    expect(bossSeed('2026-01-15')).toContain('boss:');
  });

  it('keeps distinct ids on distinct seeds', () => {
    expect(bossSeed('a')).not.toBe(bossSeed('b'));
  });
});

describe('seeded reproducibility through the real generator', () => {
  it('builds an identical fight for a roster entry every time', () => {
    for (const entry of BOSSES) {
      expect(JSON.stringify(bossFor(entry))).toBe(JSON.stringify(bossFor(entry)));
    }
  });

  it('builds identical chords, phase HP and tempo for one seed', () => {
    const a = bossFromSeed('stable', { phaseCount: 4 });
    const b = bossFromSeed('stable', { phaseCount: 4 });

    expect(a.bpm).toBe(b.bpm);
    expect(a.totalHp).toBe(b.totalHp);
    expect(a.phases.map((p) => p.hp)).toEqual(b.phases.map((p) => p.hp));
    expect(a.phases.flatMap((p) => p.chords.map((c) => c.symbol))).toEqual(
      b.phases.flatMap((p) => p.chords.map((c) => c.symbol))
    );
  });

  it('gives different roster entries different fights', () => {
    const shapes = BOSSES.map((entry) =>
      bossFor(entry)
        .phases.flatMap((p) => p.chords.map((c) => c.symbol))
        .join('|')
    );

    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it('does not correlate phases onto one draw stream', () => {
    // The real `seededRandom` closes over a single int32, so this is the
    // property most at risk from it: lengthening a fight must not disturb the
    // phases that were already there.
    const three = bossFromSeed('prefix-stable', { phaseCount: 3 });
    const five = bossFromSeed('prefix-stable', { phaseCount: 5 });

    three.phases.forEach((phase, i) => {
      expect(five.phases[i]?.name).toBe(phase.name);
      expect(five.phases[i]?.hp).toBe(phase.hp);
    });
  });
});

describe('generated fights are playable', () => {
  it('honours a forced key', () => {
    for (const entry of BOSSES) {
      if (entry.key === null) continue;
      expect(bossFor(entry).key.tonic).toBe(entry.key);
    }
  });

  it('produces the requested phase count', () => {
    for (const entry of BOSSES) {
      expect(bossFor(entry).phases).toHaveLength(entry.phaseCount);
    }
  });

  it('sets phase HP to what a clean run of that phase deals', () => {
    for (const entry of BOSSES) {
      for (const phase of bossFor(entry).phases) {
        expect(phase.hp).toBe(phase.strikes * STRIKE_BASE_DAMAGE);
      }
    }
  });

  it('voices every chord with the notes its symbol names', () => {
    for (const entry of BOSSES) {
      for (const phase of bossFor(entry).phases) {
        for (const chord of phase.chords) {
          const expected = new Set(chordPitchClasses(chord.spec.root, chord.spec.quality));
          const sounded = new Set(chord.notes.map(pitchClassOf));
          expect([...expected].every((pc) => sounded.has(pc))).toBe(true);
        }
      }
    }
  });

  it('rotates the demand so one shape cannot clear a fight', () => {
    for (const entry of BOSSES) {
      const kinds = bossFor(entry).phases.map((p) => p.kind);
      expect(new Set(kinds).size).toBeGreaterThan(1);
    }
  });

  it('never spells a chord with H for B-natural', () => {
    for (const entry of BOSSES) {
      for (const phase of bossFor(entry).phases) {
        for (const chord of phase.chords) {
          expect(chord.symbol).not.toMatch(/^H/);
        }
      }
    }
  });
});

describe('the scope fence', () => {
  it('gives a boss no mastery cell and no drill id', () => {
    /*
     * Battle awards XP only. `cellId` is a strict three-part
     * `drillId:tonic:hand` that two independent parsers depend on, and
     * `parseCellCoordinates` returns null for anything else — so an id invented
     * here would silently drop attempts out of every stats chart. The absence is
     * the feature, and it is asserted rather than trusted.
     */
    for (const entry of BOSSES) {
      const boss = bossFor(entry);
      expect(boss).not.toHaveProperty('cellId');
      expect(boss).not.toHaveProperty('drillId');
      expect(JSON.stringify(boss)).not.toMatch(/cellId|drillId|masteryTier|personalBest/i);
    }
  });

  it('gives a boss nothing resembling player health', () => {
    for (const entry of BOSSES) {
      expect(JSON.stringify(bossFor(entry))).not.toMatch(/playerHp|lives\b/i);
    }
  });
});
