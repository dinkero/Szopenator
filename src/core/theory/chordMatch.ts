/**
 * Set arithmetic between a played handful of notes and a demanded chord.
 *
 * `identifyChord` answers a different question — "what chord *is* this?" — and
 * answers it by exact pitch-class set equality, which makes it the right tool
 * for an honest "what did you actually play?" readout and the wrong tool for
 * asking whether a player hit a target. Probed directly, it gives no partial
 * credit and cannot see a slash bass:
 *
 * ```
 * C major + a stray D  [60,62,64,67]  -> add9        not "C major plus one extra"
 * buildChord C/D       [50,60,64,67]  -> add9        the D in the bass is lost
 * C6                   [60,64,67,69]  -> C6 or Am7   ambiguous, correctly so
 * ```
 *
 * All three are correct answers to *its* question. None of them tells a battle
 * whether the player landed the chord it asked for, or names what was missing so
 * the diagnosis can say something useful. Hence this module: a thin wrapper that
 * reports the difference between two pitch-class sets, plus the two facts about
 * the bass that a set cannot carry.
 *
 * Kept in a new file rather than added to `chord.ts` so the chord theory that
 * every existing drill depends on is not edited at all.
 *
 * Octave-agnostic by design: a chord voiced an octave up is the same chord, and
 * the whole point of a chord drill is that voicing is free. The one exception is
 * the bass, which is about register by definition and is checked as the lowest
 * sounding note.
 *
 * Pure: no clock, no I/O.
 */

import type { MidiNote, PitchClass } from './pitch';
import { pitchClassOf } from './pitch';
import { chordPitchClasses, type ChordSpec } from './chord';

export interface ChordMatch {
  /**
   * True when every demanded pitch class sounded, nothing extra sounded, and any
   * demanded slash bass is in the bass.
   *
   * Strict on purpose: this is the flag that decides whether a battle target was
   * met, and a "close enough" match would quietly teach a wrong voicing. The
   * fields below carry the partial credit.
   */
  readonly matched: boolean;
  /** Demanded pitch classes that never sounded, ascending. */
  readonly missingPitchClasses: readonly PitchClass[];
  /** Pitch classes that sounded but were not demanded, ascending. */
  readonly extraPitchClasses: readonly PitchClass[];
  /** True when the chord root sounded anywhere, in any octave. */
  readonly rootPresent: boolean;
  /**
   * Whether the demanded slash bass is the lowest sounding note.
   *
   * `null` when no slash bass was demanded — which is a third answer, not a
   * false one. Reporting `false` for a chord that never asked for a bass note
   * would make every root-position triad look like it had a bass error.
   */
  readonly bassCorrect: boolean | null;
  /**
   * How much of the chord sounded, 0–1: demanded classes present over demanded
   * classes total. Extra notes do not reduce it — they are reported separately,
   * the same division of labour `scoreAttempt` makes between accuracy and
   * ghosts.
   */
  readonly completeness: number;
}

/** Ascending, de-duplicated pitch classes of a set of sounding notes. */
function pitchClassSet(notes: readonly MidiNote[]): Set<PitchClass> {
  return new Set(notes.map(pitchClassOf));
}

function ascending(classes: Iterable<PitchClass>): PitchClass[] {
  return [...classes].sort((a, b) => a - b);
}

/**
 * Compares what was played against what was demanded.
 *
 * Empty input is a legitimate answer — the player did not play — and reports
 * everything missing rather than throwing, so a phase that times out with silence
 * produces a diagnosis instead of a crash.
 */
export function matchChordAttempt(
  played: readonly MidiNote[],
  target: ChordSpec
): ChordMatch {
  const demanded = new Set(chordPitchClasses(target.root, target.quality));

  // A slash bass is a chord tone the voicing genuinely demands, and it is not
  // always already in the set: the D of a C/D is not a member of C major.
  if (target.bass !== undefined) demanded.add(pitchClassOf(target.bass));

  const sounded = pitchClassSet(played);

  const missing = ascending([...demanded].filter((pc) => !sounded.has(pc)));
  const extra = ascending([...sounded].filter((pc) => !demanded.has(pc)));

  const rootPresent = sounded.has(pitchClassOf(target.root));

  /*
   * The bass is the only register-sensitive part of the comparison.
   *
   * `buildChord` places a slash bass below the voicing, so "is the bass right?"
   * is literally "is the lowest sounding note that pitch class?". Checked
   * against the lowest note rather than merely against presence, because a C/D
   * with the D on top is a C add9 — the inversion is the whole content of the
   * symbol.
   */
  let bassCorrect: boolean | null = null;
  if (target.bass !== undefined) {
    const lowest = played.length === 0 ? null : Math.min(...played);
    bassCorrect = lowest !== null && pitchClassOf(lowest) === pitchClassOf(target.bass);
  }

  const completeness =
    demanded.size === 0 ? 0 : (demanded.size - missing.length) / demanded.size;

  return {
    matched:
      played.length > 0 &&
      missing.length === 0 &&
      extra.length === 0 &&
      (bassCorrect ?? true),
    missingPitchClasses: missing,
    extraPitchClasses: extra,
    rootPresent,
    bassCorrect,
    completeness,
  };
}

/**
 * A short, honest description of what a match got wrong.
 *
 * Returns `null` on a clean match, so a caller can treat "nothing to say" as a
 * distinct case rather than printing an empty coaching line. Names pitch-class
 * *counts* rather than note names, because naming a note requires a spelling
 * context and this module has none — the caller has the key and can spell.
 *
 * Copy rule: describes the gap, never the player. No "wrong", no "failed".
 */
export function describeChordGap(match: ChordMatch): string | null {
  if (match.matched) return null;

  if (match.missingPitchClasses.length > 0 && match.extraPitchClasses.length > 0) {
    return 'Some tones are missing and some extra ones crept in.';
  }
  if (match.missingPitchClasses.length > 0) {
    return match.missingPitchClasses.length === 1
      ? 'One tone of the chord is still missing.'
      : 'Several tones of the chord are still missing.';
  }
  if (match.extraPitchClasses.length > 0) {
    return match.extraPitchClasses.length === 1
      ? 'The chord is there, with one extra tone on top.'
      : 'The chord is there, under a few extra tones.';
  }
  if (match.bassCorrect === false) {
    return 'Every tone landed — the bass note belongs at the bottom.';
  }
  return 'Not quite there yet.';
}
