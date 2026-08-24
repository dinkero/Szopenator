/**
 * Chord matching: the partial credit and slash-bass awareness `identifyChord`
 * structurally cannot give.
 *
 * `identifyChord` answers "what chord *is* this?" by exact pitch-class set
 * equality, and answers it correctly. Probed directly, that makes it the wrong
 * tool for asking whether a player hit a target:
 *
 * ```
 * C major + a stray D  [60,62,64,67]  -> add9      not "C major plus one extra"
 * buildChord C/D       [50,60,64,67]  -> add9      the bass D is lost
 * dim7                 [60,63,66,69]  -> 4 roots   ambiguous, by design
 * ```
 *
 * All three are right answers to its question, and useless for a battle that
 * needs to know what was missing so a diagnosis can name it. Those exact probes
 * are re-run here as tests, so the reasoning is not just recorded in a comment —
 * if `identifyChord` ever changed, this file says which assumption moved.
 */

import { describe, expect, it } from 'vitest';
import { buildChord, chordPitchClasses, identifyChord } from './chord';
import { describeChordGap, matchChordAttempt } from './chordMatch';
import { spec } from '../testing/chordFixtures';

/** C major triad from middle C. */
const C_MAJOR = [60, 64, 67];

describe('why this module exists', () => {
  it('identifyChord renames a chord-plus-extra rather than reporting an extra', () => {
    // The premise of the whole module, kept as a live probe rather than a claim.
    expect(identifyChord([60, 62, 64, 67])).toEqual([{ root: 0, quality: 'add9' }]);

    const match = matchChordAttempt([60, 62, 64, 67], spec(0, 'major'));
    expect(match.matched).toBe(false);
    expect(match.extraPitchClasses).toEqual([2]);
    expect(match.missingPitchClasses).toEqual([]);
    // Everything demanded was played; the chord is complete and over-filled.
    expect(match.completeness).toBe(1);
  });

  it('identifyChord cannot see a slash bass', () => {
    const slash = buildChord(60, { quality: 'major', inversion: 0, bass: 2, spelling: 'flat' });
    expect(slash.symbol).toBe('C/D');
    // The D is in the bass, but a pitch-class set has no register.
    expect(identifyChord(slash.notes)).toEqual([{ root: 0, quality: 'add9' }]);

    const match = matchChordAttempt(slash.notes, spec(0, 'major', 2));
    expect(match.matched).toBe(true);
    expect(match.bassCorrect).toBe(true);
  });

  it('identifyChord is ambiguous where ambiguity is correct', () => {
    // Four equally valid roots for a diminished 7th. Retained for the honest
    // "what did you actually play?" readout; useless as a target check.
    expect(identifyChord([60, 63, 66, 69]).length).toBe(4);
    // C6 and Am7 share pitch classes.
    expect(identifyChord([60, 64, 67, 69]).length).toBe(2);
  });
});

describe('matchChordAttempt', () => {
  it('matches an exact chord', () => {
    const match = matchChordAttempt(C_MAJOR, spec(0, 'major'));

    expect(match.matched).toBe(true);
    expect(match.missingPitchClasses).toEqual([]);
    expect(match.extraPitchClasses).toEqual([]);
    expect(match.rootPresent).toBe(true);
    expect(match.completeness).toBe(1);
  });

  it('ignores octave and duplication', () => {
    // A chord voiced an octave up is the same chord, and voicing is free in a
    // chord drill. Doubling the root is a voicing choice, not an extra tone.
    expect(matchChordAttempt([72, 76, 79], spec(0, 'major')).matched).toBe(true);
    expect(matchChordAttempt([60, 64, 67, 72], spec(0, 'major')).matched).toBe(true);
    expect(matchChordAttempt([48, 64, 67, 84, 88], spec(0, 'major')).matched).toBe(true);
  });

  it('matches any inversion, since the symbol does not demand one', () => {
    // A plain inversion adds no slash in this app: the keyboard diagram tells
    // the player the inversion, and writing C/E would demand exactly the
    // notation literacy the app works around.
    const firstInversion = buildChord(60, { quality: 'major', inversion: 1, spelling: 'sharp' });
    expect(matchChordAttempt(firstInversion.notes, spec(0, 'major')).matched).toBe(true);
  });

  it('names what is missing, with partial credit', () => {
    // The third dropped: the tone that carries the chord's quality.
    const match = matchChordAttempt([60, 67], spec(0, 'major'));

    expect(match.matched).toBe(false);
    expect(match.missingPitchClasses).toEqual([4]);
    expect(match.extraPitchClasses).toEqual([]);
    expect(match.rootPresent).toBe(true);
    expect(match.completeness).toBeCloseTo(2 / 3, 5);
  });

  it('reports the root separately from completeness', () => {
    // A rootless voicing is a real jazz voicing, and it is a different fact
    // about the attempt from "two of three tones landed".
    const match = matchChordAttempt([64, 67], spec(0, 'major'));

    expect(match.rootPresent).toBe(false);
    expect(match.missingPitchClasses).toEqual([0]);
    expect(match.completeness).toBeCloseTo(2 / 3, 5);
  });

  it('does not let extra notes reduce completeness', () => {
    // Same division of labour the scorer makes between accuracy and ghosts:
    // "did you find the tones" and "did you add anything" are two questions.
    const match = matchChordAttempt([60, 62, 64, 67, 69], spec(0, 'major'));

    expect(match.completeness).toBe(1);
    expect(match.extraPitchClasses).toEqual([2, 9]);
    expect(match.matched).toBe(false);
  });

  it('handles a seventh chord', () => {
    const dm7 = buildChord(62, { quality: 'minor7', inversion: 0, spelling: 'flat' });
    expect(matchChordAttempt(dm7.notes, spec(2, 'minor7')).matched).toBe(true);

    // Dm7 without its seventh is a D minor triad: three of four tones.
    const noSeventh = matchChordAttempt([62, 65, 69], spec(2, 'minor7'));
    expect(noSeventh.matched).toBe(false);
    expect(noSeventh.completeness).toBeCloseTo(3 / 4, 5);
    expect(noSeventh.missingPitchClasses).toEqual([0]);
  });

  describe('slash bass', () => {
    it('demands the bass note at the bottom', () => {
      // The inversion is the whole content of the symbol: a C/D with the D on
      // top is a C add9, and calling it a match would teach the wrong voicing.
      const wrongRegister = matchChordAttempt([60, 64, 67, 74], spec(0, 'major', 2));

      expect(wrongRegister.bassCorrect).toBe(false);
      expect(wrongRegister.matched).toBe(false);
      // Every demanded pitch class is present, though — which is why the bass
      // needs its own field rather than being folded into the sets.
      expect(wrongRegister.missingPitchClasses).toEqual([]);
      expect(wrongRegister.extraPitchClasses).toEqual([]);
    });

    it('counts the bass as a demanded tone even when it is not a chord tone', () => {
      // The D of a C/D is not a member of C major, so it has to be added to the
      // demanded set or it would read as an extra.
      const match = matchChordAttempt([50, 60, 64, 67], spec(0, 'major', 2));

      expect(match.matched).toBe(true);
      expect(match.extraPitchClasses).toEqual([]);
      expect(chordPitchClasses(0, 'major')).not.toContain(2);
    });

    it('reports null rather than false when no bass was demanded', () => {
      // A third answer, not a false one. Reporting false would make every
      // root-position triad look like it had a bass error.
      expect(matchChordAttempt(C_MAJOR, spec(0, 'major')).bassCorrect).toBeNull();
    });

    it('notices a missing bass note', () => {
      const match = matchChordAttempt(C_MAJOR, spec(0, 'major', 2));

      expect(match.bassCorrect).toBe(false);
      expect(match.missingPitchClasses).toEqual([2]);
      expect(match.completeness).toBeCloseTo(3 / 4, 5);
    });
  });

  describe('adversarial input', () => {
    it('treats silence as everything missing, not as a match', () => {
      const match = matchChordAttempt([], spec(0, 'major'));

      expect(match.matched).toBe(false);
      expect(match.missingPitchClasses).toEqual([0, 4, 7]);
      expect(match.rootPresent).toBe(false);
      expect(match.completeness).toBe(0);
    });

    it('never reports a match for silence even against a bassless chord', () => {
      // The guard for the obvious bug: `missing.length === 0 && extra.length === 0`
      // is vacuously true for an empty demanded set, so emptiness is checked.
      expect(matchChordAttempt([], spec(0, 'major', 2)).matched).toBe(false);
    });

    it('reads a wholly wrong chord as wholly wrong', () => {
      const match = matchChordAttempt([61, 65, 68], spec(0, 'major'));

      expect(match.matched).toBe(false);
      expect(match.completeness).toBe(0);
      expect(match.missingPitchClasses).toEqual([0, 4, 7]);
      expect(match.extraPitchClasses).toEqual([1, 5, 8]);
    });

    it('is unaffected by the order notes arrive in', () => {
      // Played order carries no information about chord identity; the timing
      // scorer is what grades a roll.
      const ascending = matchChordAttempt([60, 64, 67], spec(0, 'major'));
      const scrambled = matchChordAttempt([67, 60, 64], spec(0, 'major'));

      expect(scrambled).toEqual(ascending);
    });

    it('handles negative and extreme pitch classes in the target', () => {
      // `pitchClassOf` normalises, so a caller doing arithmetic on roots cannot
      // produce a silently unmatchable target.
      expect(matchChordAttempt(C_MAJOR, spec(-12, 'major')).matched).toBe(true);
      expect(matchChordAttempt(C_MAJOR, spec(24, 'major')).matched).toBe(true);
    });
  });
});

describe('describeChordGap', () => {
  it('says nothing when there is nothing to say', () => {
    expect(describeChordGap(matchChordAttempt(C_MAJOR, spec(0, 'major')))).toBeNull();
  });

  it('describes the gap, never the player', () => {
    // Copy rule: coaches, never shames. No "wrong", no "failed", and the word
    // "you" does not appear because the subject is the chord.
    const cases = [
      matchChordAttempt([60, 67], spec(0, 'major')),
      matchChordAttempt([60, 62, 64, 67], spec(0, 'major')),
      matchChordAttempt([60, 62, 67], spec(0, 'major')),
      matchChordAttempt([60, 64, 67, 74], spec(0, 'major', 2)),
      matchChordAttempt([], spec(0, 'major')),
    ];

    for (const match of cases) {
      const message = describeChordGap(match);
      expect(message).not.toBeNull();
      expect(message ?? '').not.toMatch(/\b(wrong|fail|failed|bad|error|incorrect)\b/i);
      expect(message ?? '').not.toMatch(/\b(stave|staff|clef|sheet music)\b/i);
    }
  });

  it('distinguishes a missing tone from an extra one', () => {
    expect(describeChordGap(matchChordAttempt([60, 67], spec(0, 'major')))).toMatch(/missing/i);
    expect(describeChordGap(matchChordAttempt([60, 62, 64, 67], spec(0, 'major')))).toMatch(
      /extra/i
    );
  });

  it('names the bass when the bass is the only thing out of place', () => {
    const match = matchChordAttempt([60, 64, 67, 74], spec(0, 'major', 2));
    expect(describeChordGap(match)).toMatch(/bass/i);
  });
});
