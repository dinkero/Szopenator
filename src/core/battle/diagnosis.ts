/**
 * The diagnosis card: what held, and what specifically resisted.
 *
 * This module is the point of the whole no-lose design. A battle that ends with
 * the boss standing produces a *diagnosis*, not a verdict — it names the phase
 * that held and the chord inside it that resisted, and hands that chord to a
 * Workshop room. A lost battle therefore **is** the spaced-repetition mechanism
 * firing visibly: it does not tell the player they failed, it tells them what to
 * practise and offers to open it.
 *
 * ## The copy fence lives here
 *
 * Every line the end screen shows is generated in this module, so the vocabulary
 * rule is enforceable in one place and by test rather than by review. Nothing
 * here may emit *fail*, *failed*, *lose*, *lost*, *defeat*, *game over* or *you
 * died*. The permitted register is *held*, *survived*, *still standing*,
 * *unfinished*. `diagnosis.test.ts` runs every generated string in this file
 * against that pattern over a spread of seeds, because the failure mode is a
 * plausible sentence arriving later from someone reaching for the obvious word.
 *
 * The rule is not merely cosmetic. There is no lose condition in the mechanics,
 * so defeat vocabulary would be describing something that does not exist — the
 * copy would be inaccurate before it was unkind.
 *
 * ## What "specifically resisted" means
 *
 * `identifyChord` cannot answer this: it demands exact pitch-class set equality,
 * so it yields no partial credit and cannot see a slash bass. The reading comes
 * from `matchChordAttempt`, which reports completeness, missing and extra tones
 * and bass correctness — and from the measured spread, which is how a chord that
 * was entirely correct but arrived rolled gets named as such rather than being
 * lumped in with a chord the player does not know.
 *
 * Pure: no clock, no I/O.
 */

import { pitchClassName } from '../theory/pitch';
import { CHORD_SPREAD_TOLERANCE_MS } from '../scoring/scoring';
import type { Boss, BossPhase, PhaseChord } from './boss';
import type { BattleProgress, PhaseProgress, ResolvedStrike } from './phase';
import { bossFell, heldPercent } from './phase';

/** What kind of gap the diagnosis found. Drives the coaching line. */
export type ResistanceKind =
  /** The tones were all there; they did not arrive together. */
  | 'spread'
  /** Part of the chord did not sound. */
  | 'incomplete'
  /** The chord sounded, with tones it did not ask for. */
  | 'padded'
  /** Every tone landed; the demanded bass was not at the bottom. */
  | 'bass'
  /** Nothing was played into this phase. */
  | 'silent'
  /** The phase was cleared, or the fight ended with nothing to report. */
  | 'none';

export interface ChordResistance {
  readonly chord: PhaseChord;
  readonly kind: ResistanceKind;
  /** Mean spread across this chord's strikes, in milliseconds. */
  readonly meanSpreadMs: number;
  /** Mean share of the chord's tones that sounded, 0–1. */
  readonly meanCompleteness: number;
  /** How many times the phase asked for this chord. */
  readonly attempts: number;
}

export interface Diagnosis {
  /** True when the boss ran out of HP. */
  readonly bossFell: boolean;
  /** Boss HP left, as a whole percentage. A progress fact, never a verdict. */
  readonly heldPercent: number;
  /** Total damage dealt across the fight. Banks as XP either way. */
  readonly damageDealt: number;
  /**
   * The phase that held, or `null` when every phase was cleared.
   *
   * The *first* phase that held, not the worst: the fight is ordered, and the
   * player is owed the thing that stopped them rather than a ranking.
   */
  readonly phaseThatHeld: BossPhase | null;
  /**
   * The chord inside that phase which resisted most, or `null`.
   *
   * This is the chord the Workshop room is preloaded with — the single primary
   * action on the card.
   */
  readonly resistance: ChordResistance | null;
  /** The chords in that phase that did land, so the card can say so first. */
  readonly landedChords: readonly PhaseChord[];
  /** Headline. Names the outcome in the permitted register. */
  readonly headline: string;
  /** One or two sentences naming what happened and what to do about it. */
  readonly detail: string;
  /**
   * Label for the primary action, or `null` when there is nothing to practise.
   *
   * Always a Workshop room when a chord resisted: the route back in is a drill,
   * not a retry button, because retrying the fight is what a player does instead
   * of fixing the thing that stopped them.
   */
  readonly practiceLabel: string | null;
}

/** Groups a phase's strikes by the chord they were aimed at. */
function byChord(strikes: readonly ResolvedStrike[]): Map<string, ResolvedStrike[]> {
  const groups = new Map<string, ResolvedStrike[]>();
  for (const strike of strikes) {
    const existing = groups.get(strike.chord.symbol);
    if (existing === undefined) groups.set(strike.chord.symbol, [strike]);
    else existing.push(strike);
  }
  return groups;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Classifies what went wrong with one chord across its strikes.
 *
 * Ordered by what is most useful to say, not by severity. Silence first because
 * there is nothing else to report; then incompleteness, because a missing tone
 * is a vocabulary gap and outranks a timing note; then the bass, then padding,
 * and spread last — spread is the diagnosis for a chord the player *knows*, and
 * saying "your Dm7 arrived spread" is only honest once the Dm7 is actually
 * there.
 */
function classify(strikes: readonly ResolvedStrike[]): ResistanceKind {
  if (strikes.length === 0) return 'none';
  if (strikes.every((s) => s.silent)) return 'silent';

  const played = strikes.filter((s) => !s.silent);
  if (played.length === 0) return 'silent';

  const meanCompleteness = mean(played.map((s) => s.match.completeness));
  if (meanCompleteness < 1) return 'incomplete';

  if (played.some((s) => s.match.bassCorrect === false)) return 'bass';
  if (played.some((s) => s.match.extraPitchClasses.length > 0)) return 'padded';

  const meanSpread = mean(played.map((s) => s.spreadMs));
  if (meanSpread > CHORD_SPREAD_TOLERANCE_MS) return 'spread';

  return 'none';
}

/**
 * A score for how much a chord resisted, lowest is worst.
 *
 * Completeness dominates, with spread as the tie-break: a chord half of whose
 * tones are missing needs work more urgently than one that is merely loose, and
 * a fight where both happened should hand the player the former.
 */
function resistanceScore(strikes: readonly ResolvedStrike[]): number {
  const played = strikes.filter((s) => !s.silent);
  if (played.length === 0) return -1;

  const completeness = mean(played.map((s) => s.match.completeness));
  const tightness = mean(played.map((s) => s.damage.tightness));
  return completeness * 2 + tightness;
}

/**
 * Finds the chord that resisted most inside a phase.
 *
 * Returns `null` when everything in the phase landed cleanly, which is a real
 * case: a phase can hold simply because its clock ran out with the player
 * playing well but not quite fast enough to drain it.
 */
export function findResistance(phase: PhaseProgress): ChordResistance | null {
  const groups = byChord(phase.strikes);
  if (groups.size === 0) return null;

  let worst: { strikes: ResolvedStrike[]; score: number } | null = null;

  for (const strikes of groups.values()) {
    const score = resistanceScore(strikes);
    if (worst === null || score < worst.score) worst = { strikes, score };
  }

  if (worst === null) return null;

  const kind = classify(worst.strikes);
  if (kind === 'none') return null;

  const first = worst.strikes[0];
  if (first === undefined) return null;

  const played = worst.strikes.filter((s) => !s.silent);

  return {
    chord: first.chord,
    kind,
    meanSpreadMs: mean(played.map((s) => s.spreadMs)),
    meanCompleteness: mean(played.map((s) => s.match.completeness)),
    attempts: worst.strikes.length,
  };
}

/** Chords in a phase whose strikes were all clean. Named first, on purpose. */
function landedIn(phase: PhaseProgress, resisted: PhaseChord | null): PhaseChord[] {
  const landed: PhaseChord[] = [];

  for (const strikes of byChord(phase.strikes).values()) {
    const first = strikes[0];
    if (first === undefined) continue;
    if (resisted !== null && first.chord.symbol === resisted.symbol) continue;
    if (strikes.every((s) => s.damage.clean)) landed.push(first.chord);
  }

  return landed;
}

/**
 * The coaching line for a resistance.
 *
 * Names the gap and the next action, never the player. Every branch stays inside
 * the permitted vocabulary, and the phrasing is the book's: specific,
 * challenge-framed, and pointed at a fix rather than at a fault.
 */
function resistanceSentence(resistance: ChordResistance): string {
  const { chord } = resistance;
  const root = pitchClassName(chord.spec.root, chord.spec.spelling);

  switch (resistance.kind) {
    case 'spread':
      return `Your ${chord.symbol} has every tone in it — it arrived spread, around ${Math.round(
        resistance.meanSpreadMs
      )} ms between the first note and the last. Drop the tempo and put them down as one movement.`;
    case 'incomplete':
      return `The ${chord.symbol} came through partly — roughly ${Math.round(
        resistance.meanCompleteness * 100
      )}% of its tones sounded. Take it slowly with the shape under your hand before you chase the clock.`;
    case 'padded':
      return `The ${chord.symbol} is there, with tones on top of it that the shape does not ask for. Lift the extras and the chord will read cleanly.`;
    case 'bass':
      return `Every tone of the ${chord.symbol} landed — the bass note belongs underneath the voicing, and that is what the slash in the symbol is telling you.`;
    case 'silent':
      return `The ${chord.symbol} did not get played. Start with ${root} in your hand and build the shape upward — this one is unfinished, not out of reach.`;
    case 'none':
      return `The ${chord.symbol} landed.`;
  }
}

/**
 * Builds the diagnosis for a finished fight.
 *
 * Total: a fight that ended before a single note was played, or one whose boss
 * has no phases at all, produces a card rather than a crash. The player is told
 * something true in every case, which is the minimum a screen shown at the end
 * of a fight has to manage.
 */
export function diagnose(boss: Boss, progress: BattleProgress): Diagnosis {
  const held = heldPercent(boss, progress);
  const fell = bossFell(progress);

  const heldIndex = progress.phases.findIndex((p) => p.outcome === 'held');
  const heldPhaseProgress = heldIndex === -1 ? null : progress.phases[heldIndex] ?? null;
  const phaseThatHeld = heldIndex === -1 ? null : boss.phases[heldIndex] ?? null;

  const resistance = heldPhaseProgress === null ? null : findResistance(heldPhaseProgress);
  const landedChords =
    heldPhaseProgress === null ? [] : landedIn(heldPhaseProgress, resistance?.chord ?? null);

  return {
    bossFell: fell,
    heldPercent: held,
    damageDealt: progress.damageDealt,
    phaseThatHeld,
    resistance,
    landedChords,
    headline: headlineFor(boss, fell, held),
    detail: detailFor(progress, phaseThatHeld, resistance, landedChords, fell),
    practiceLabel:
      resistance === null ? null : `Take ${resistance.chord.symbol} into the Workshop`,
  };
}

/**
 * The headline.
 *
 * "Held at 38%" is a measurement, and it is phrased as one. The boss is the
 * subject of the sentence throughout — it held, it is still standing — because
 * the alternative phrasing puts the player in the subject position of a sentence
 * about not succeeding, which is the whole thing this design removes.
 */
function headlineFor(boss: Boss, fell: boolean, held: number): string {
  if (fell) return `${boss.name} is down.`;
  return `${boss.name} held at ${held}%.`;
}

function detailFor(
  progress: BattleProgress,
  phaseThatHeld: BossPhase | null,
  resistance: ChordResistance | null,
  landedChords: readonly PhaseChord[],
  fell: boolean
): string {
  const banked = `Every point of damage you dealt is banked as XP — ${progress.damageDealt} of it.`;

  if (fell) {
    return `You took it through every phase. ${banked}`;
  }

  if (phaseThatHeld === null) {
    /*
     * Phrased carefully, and the test caught the first attempt at it.
     *
     * "Nothing was at stake, and nothing was lost" reads as reassuring and trips
     * the fence on `lost` — which is the fence doing its job rather than being
     * pedantic. A sentence about not losing still puts losing in the player's
     * head, and there is no lose condition here for it to refer to. The positive
     * statement of the same fact carries no such freight.
     */
    return `The fight is unfinished — your streak and your stars were never in play. ${banked}`;
  }

  const landedNote =
    landedChords.length === 0
      ? ''
      : `${landedChords.map((c) => c.symbol).join(' and ')} landed clean. `;

  if (resistance === null) {
    return `${phaseThatHeld.name} phase held. ${landedNote}${banked}`;
  }

  return `${phaseThatHeld.name} phase held. ${landedNote}${resistanceSentence(resistance)} ${banked}`;
}
