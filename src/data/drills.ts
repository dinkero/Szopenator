/**
 * Drill catalogue, daily challenge and quest generation.
 *
 * All content is *generated* from `core/theory` rules rather than transcribed
 * from any source: the scale degrees, the fingerings and the tempo ladder are
 * all computed. The curriculum material is reference for the pedagogy, never a
 * runtime dependency.
 *
 * Phase 1 ships exactly one drill. Scale Runner has to feel excellent before a
 * second one starts, so this module is deliberately narrow.
 */

import { circleOfFifths, keyContext, keyLabel } from '../core/theory/scale';
import type { ScaleType } from '../core/theory/scale';
import { pitchClassOf, type PitchClass } from '../core/theory/pitch';
import type { Hand } from '../core/fingering/fingering';
import type { ChunkSegment } from '../core/fingering/chunks';
// This module depends on `chunkDrills`, never the reverse: `chunkDrills` imports
// only from `core/`, so the dependency stays one-directional and there is no
// cycle. Adapting chunks *into* `DrillInstance` here rather than teaching
// `chunkDrills` about the catalogue is what keeps that true.
import { CHUNK_DRILL, CHUNK_DRILL_ID, type ChunkDrillInstance } from './chunkDrills';
import {
  SUBDIVISION_ORDER,
  TEMPO_LADDER,
  difficultyLadder,
  ladderIndex,
  previousRung,
  type Subdivision,
} from '../core/exercise/timeline';
import { GRADE_THRESHOLDS } from '../core/scoring/scoring';
import { cellId, type MasteryCell } from '../core/progression/mastery';
import { selectQuestCells } from '../core/progression/mastery';
import type { DayKey } from '../core/progression/streak';

export const SCALE_RUNNER_ID = 'scaleRunner';

/**
 * The blues scale run.
 *
 * A **separate drill id**, not a variant of `scaleRunner`, and that decision is
 * the load-bearing one in this whole feature. Mastery cells are addressed by
 * `drillId:tonic:hand` — three colon-separated parts, and two independent parsers
 * depend on exactly three. `parseCellId` below is lenient, but
 * `core/stats/keyProgress.parseCellCoordinates` returns `null` for anything else,
 * and a null there silently drops the attempt from every stats chart with no
 * error anywhere.
 *
 * So a fourth `scaleType` segment is not an option. Nor is reusing
 * `scaleRunner:0:right` for a C blues run: that cell already means C *major*, and
 * a blues pass would award the major scale's star, replace its personal best, and
 * therefore hand its ghost replay a blues run. Both failures are silent.
 *
 * Folding the scale type into the drill id resolves both at once. The id stays
 * three parts, both parsers keep working unchanged, and `scaleTypeFor` recovers
 * the scale from the drill — so the cell id still fully determines what was
 * played. It also matches what the mastery grid already is: its axis is
 * `key × drill × hand`, and "the blues scale in C" genuinely is a different skill
 * from "C major", not the same skill with a flag on it. No profile migration:
 * blues cells are simply new keys in a record that was always open-ended.
 */
export const BLUES_SCALE_ID = 'bluesScale';

export interface DrillDefinition {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  /**
   * Whether a pass of this drill can certify a mastery star.
   *
   * Not every playable drill is a *test*. A chunk drill is five or six notes
   * looped at a deliberately slow tempo, so it grades S almost by construction —
   * and because chunk work is attributed to the scale it serves, letting it
   * certify would hand the whole scale a bronze star, a `bestBpm` and a personal
   * best it never earned. Practice and certification are different claims, and
   * this flag is where the difference is stated once rather than re-derived at
   * each call site.
   */
  readonly certifiesMastery: boolean;
  /**
   * The scale shape this drill runs.
   *
   * On the definition rather than on each instance's caller, so the drill id is
   * enough to recover the scale — which is what lets a three-part cell id stay
   * unambiguous. The chunk drill carves its segment out of a major scale, so it
   * reports `major` honestly.
   */
  readonly scaleType: ScaleType;
}

export const DRILLS: readonly DrillDefinition[] = [
  {
    id: SCALE_RUNNER_ID,
    name: 'Scale Runner',
    summary: 'Play the scale with the falling notes. Even touch, steady pulse.',
    certifiesMastery: true,
    scaleType: 'major',
  },
  {
    id: BLUES_SCALE_ID,
    name: 'Blues Scale',
    summary:
      'Six notes and the flattened fifth. Same lane, same even touch — no prescribed fingering.',
    /*
     * Certifies, unlike the chunk drill, and for the opposite reason.
     *
     * A chunk is a five-note loop pitched below the tempo that breaks it, so it
     * grades S by construction and shares the parent scale's cell — certifying
     * would be a claim about a skill it never tested. A blues scale run is a
     * whole scale, up and back down, graded by the same `scoreAttempt` against
     * the same timing windows, on its *own* cells. Bronze here means "I can play
     * the blues scale in this key at all", which is exactly true, and gold still
     * demands S at 120 bpm with evenness above 85.
     *
     * The absence of prescribed fingering does not weaken that. The star tiers
     * measure grade, tempo and evenness; none of them has ever measured
     * fingering, because MIDI cannot see it.
     */
    certifiesMastery: true,
    scaleType: 'blues',
  },
  {
    id: CHUNK_DRILL_ID,
    name: CHUNK_DRILL.name,
    summary: CHUNK_DRILL.summary,
    // Practice, not a test. See `certifiesMastery` above.
    certifiesMastery: false,
    scaleType: 'major',
  },
];

/** Looks a drill definition up by id. */
export function findDrill(drillId: string): DrillDefinition | undefined {
  return DRILLS.find((drill) => drill.id === drillId);
}

/**
 * Whether a pass of this drill may write a mastery star or a personal best.
 *
 * Defaults to `false` for an unknown id: a drill this module has never heard of
 * has not been reviewed for whether it certifies anything, and silently awarding
 * stars is the worse failure.
 */
export function certifiesMastery(drillId: string): boolean {
  return findDrill(drillId)?.certifiesMastery ?? false;
}

/**
 * The scale shape a drill runs.
 *
 * Defaults to `major` for an unknown id, which is the safe direction: a drill this
 * module has never heard of is far more likely to be a major-scale variant than a
 * blues one, and a wrong shape would produce a timeline of the wrong notes rather
 * than a silent data problem.
 */
export function scaleTypeFor(drillId: string): ScaleType {
  return findDrill(drillId)?.scaleType ?? 'major';
}

/**
 * Whether this drill has a prescribed fingering at all.
 *
 * Only the major-scale shapes do: `core/fingering` covers the 12 major scales and
 * nothing else, and `exerciseNotes` returns null fingers for every other scale
 * type rather than inventing plausible-looking numbers. Surfaced here so the UI
 * can *say* that no fingering is prescribed instead of rendering a lane full of
 * blank badges and letting the player wonder what they are missing. Hard rule 4
 * cuts both ways: fingering is displayed where it is prescribed, and where it is
 * not, the app must not imply one exists.
 */
export function hasPrescribedFingering(drillId: string): boolean {
  return scaleTypeFor(drillId) === 'major';
}

/**
 * What a chunk instance adds to a `DrillInstance`.
 *
 * Carried on the instance rather than kept in a parallel lookup so that the
 * single object the screen state already owns fully determines the timeline. The
 * alternative — a chunk registry keyed by cell id — would let the instance and
 * its notes drift apart, and the instance is what `useDrillSession` is keyed to.
 */
export interface ChunkPlan {
  /** The notes around one crossing, with their prescribed fingers. */
  readonly segment: ChunkSegment;
  readonly repeats: number;
  /** 1-based scale degree the crossing lands on. */
  readonly degree: number;
  /** Coaching line for the move. Describes it; never claims to have seen it. */
  readonly coaching: string;
}

/** A fully specified drill instance the player can start. */
export interface DrillInstance {
  readonly drillId: string;
  readonly tonic: PitchClass;
  readonly hand: Hand;
  readonly bpm: number;
  readonly subdivision: Subdivision;
  readonly octaves: number;
  /**
   * The scale shape to play.
   *
   * Always derived from `drillId` via `scaleTypeFor`, never set independently, so
   * the label, the timeline and the mastery cell cannot disagree about what is
   * being played. Carried on the instance anyway because the instance is what the
   * screen state owns and what `useDrillSession` is keyed to — the timeline
   * builder should not have to reach back into the catalogue.
   */
  readonly scaleType: ScaleType;
  /**
   * Mastery cell this instance is attributed to.
   *
   * "Attributed to", not "fills": a chunk instance points at the scale it is
   * practice *for*, and `certifiesMastery` decides whether an attempt may write a
   * star there. Chunks deliberately share the parent scale's cell rather than
   * getting their own, so the grid is not inflated with per-crossing entries.
   */
  readonly cellId: string;
  /** Display label, e.g. `C major · right hand · 80 bpm`. */
  readonly label: string;
  /**
   * Present only on a chunk instance, and the thing that makes it one.
   *
   * `useDrillSession` builds a looped chunk timeline when this is set and a scale
   * timeline otherwise. Absent — not `undefined` — on an ordinary scale run, so
   * `exactOptionalPropertyTypes` keeps "not a chunk" distinguishable from "a
   * chunk whose plan went missing".
   */
  readonly chunk?: ChunkPlan;
}

/** Keys the curriculum starts with: C, G and F, per the fingering-first plan. */
export const STARTER_KEYS: readonly PitchClass[] = [0, 7, 5];

/**
 * Human-readable label for a drill instance. Letter names only — never notation.
 *
 * The scale name comes from `keyLabel`, which pairs the tonic with the key's own
 * spelling preference. That is what makes a blues drill read `Eb blues` rather
 * than `D# blues`: `spellingForKey` forces flats for blues and minor pentatonic
 * regardless of tonic, because that is how the flattened third, fifth and seventh
 * are always named in the material. Hard-coding ` major` here, as this function
 * previously did, would have mislabelled every non-major drill.
 */
export function describeInstance(
  tonic: PitchClass,
  hand: Hand,
  bpm: number,
  subdivision: Subdivision,
  scaleType: ScaleType = 'major'
): string {
  const handLabel = hand === 'right' ? 'right hand' : 'left hand';
  return `${keyLabel(keyContext(tonic, scaleType))} · ${handLabel} · ${subdivision} · ${bpm} bpm`;
}

/**
 * Builds a drill instance, deriving its cell id, scale type and label.
 *
 * The scale type is derived from the drill id rather than accepted as a separate
 * argument. That is deliberate: it makes "which scale" and "which cell" a single
 * fact, so no caller can construct an instance whose label says blues while its
 * cell id claims the major scale's star.
 */
export function makeInstance(options: {
  tonic: PitchClass;
  hand: Hand;
  bpm: number;
  subdivision: Subdivision;
  octaves?: number;
  drillId?: string;
}): DrillInstance {
  const tonic = pitchClassOf(options.tonic);
  const drillId = options.drillId ?? SCALE_RUNNER_ID;
  const scaleType = scaleTypeFor(drillId);

  return {
    drillId,
    tonic,
    hand: options.hand,
    bpm: options.bpm,
    subdivision: options.subdivision,
    octaves: options.octaves ?? 1,
    scaleType,
    cellId: cellId(drillId, tonic, options.hand),
    label: describeInstance(tonic, options.hand, options.bpm, options.subdivision, scaleType),
  };
}

/**
 * Turns a chunk drill into an ordinary `DrillInstance`.
 *
 * This is the whole of what made the chunk modules unreachable: they were
 * complete, tested and shaped correctly, but spoke `ChunkDrillInstance` while
 * every screen, `App`'s screen state and `useDrillSession` speak `DrillInstance`.
 * Adapting at the boundary keeps one drill screen and one session hook rather
 * than a second, near-identical pipeline — the chunk timeline is already a plain
 * `NoteTimeline`, so nothing downstream needs to change.
 *
 * The label and the cell id are taken from the chunk instance unchanged, so the
 * crossing is named on screen and the practice is still credited to the scale it
 * serves.
 */
export function instanceFromChunk(chunk: ChunkDrillInstance): DrillInstance {
  return {
    drillId: chunk.drillId,
    tonic: chunk.tonic,
    hand: chunk.hand,
    bpm: chunk.bpm,
    subdivision: chunk.subdivision,
    // A chunk is a handful of notes carved out of one octave, whatever range it
    // was cut from. Matches `chunkSpec`'s own reasoning in `chunkTimeline`.
    octaves: 1,
    // Chunks are cut out of a major scale, so this is a statement of fact rather
    // than a default: `core/fingering/chunks` builds them from
    // `scaleNotes(start, 'major', …)` and the crossings only exist because the
    // major fingering prescribes them.
    scaleType: scaleTypeFor(chunk.drillId),
    cellId: chunk.cellId,
    label: chunk.label,
    chunk: {
      segment: chunk.segment,
      repeats: chunk.repeats,
      degree: chunk.degree,
      coaching: chunk.coaching,
    },
  };
}

/**
 * Difficulty multiplier for an instance, from its rung on the ladder.
 *
 * Falls back to the bottom rung for an off-ladder tempo rather than throwing:
 * an odd bpm is a reason to award less XP, not to break the results card.
 */
export function rungIndexFor(subdivision: Subdivision, bpm: number): number {
  const index = ladderIndex(subdivision, bpm);
  return index === -1 ? 0 : index;
}

/**
 * Composite below which the ladder backs off, taken from the grade table rather
 * than hard-coded so the two can never drift apart.
 */
export const BACK_OFF_COMPOSITE: number =
  GRADE_THRESHOLDS.find((g) => g.grade === 'C')?.min ?? 72;

/** What the results card offers when an attempt lands under the threshold. */
export interface TempoBackOff {
  /** The same drill, one rung down the ladder. */
  readonly instance: DrillInstance;
  /** Coaching line naming the concrete tempo being suggested. */
  readonly message: string;
  /** Short label for the button that takes the offer. */
  readonly actionLabel: string;
}

/**
 * The parts of a `DrillResult` the back-off decision reads.
 *
 * Structural rather than the whole result so tests can state a case in three
 * lines, and so this module never depends on scoring internals. `DrillResult`
 * satisfies it.
 */
export interface BackOffInput {
  readonly composite: number;
  readonly hits?: readonly { readonly isCrossing: boolean; readonly deltaMs: number | null }[];
}

/**
 * The easier instance to offer after a weak attempt, or `null` if there is none.
 *
 * The play-along guidance is explicit: if you are not playing accurately, back
 * up and review the slower tempos. Below a C the player is drilling in mistakes,
 * so the card offers the next rung down in one action rather than leaving them
 * on a tempo they cannot hold — the autopilot trap the curriculum warns about.
 *
 * Pure and total. Returns `null` at the bottom of the ladder, at or above the
 * threshold, and for an off-ladder tempo, where "the next rung down" is not
 * defined.
 */
export function suggestTempoBackOff(
  instance: DrillInstance,
  result: BackOffInput
): TempoBackOff | null {
  if (result.composite >= BACK_OFF_COMPOSITE) return null;

  const easier = previousRung(instance.subdivision, instance.bpm);
  if (easier === null) return null;

  const tempo = `${easier.bpm} bpm`;
  const paceNote =
    easier.subdivision === instance.subdivision ? tempo : `${easier.subdivision} notes at ${tempo}`;

  // Crossings are prescribed, so the drill always knows where they are. What is
  // read here is *timing at those notes*, never which finger played them.
  const message = crossingsAreShaky(result)
    ? `Back up to ${paceNote} and nail the crossing.`
    : `Back up to ${paceNote} and let every note land clean.`;

  return {
    instance: makeInstance({
      tonic: instance.tonic,
      hand: instance.hand,
      bpm: easier.bpm,
      subdivision: easier.subdivision,
      octaves: instance.octaves,
      drillId: instance.drillId,
    }),
    message,
    actionLabel: `Drop to ${easier.bpm} bpm`,
  };
}

/** True when the notes at prescribed crossings were the loose ones. */
function crossingsAreShaky(result: BackOffInput): boolean {
  const crossings = result.hits?.filter((h) => h.isCrossing) ?? [];
  if (crossings.length === 0) return false;

  if (crossings.some((h) => h.deltaMs === null)) return true;

  const spread =
    crossings.reduce((sum, h) => sum + Math.abs(h.deltaMs ?? 0), 0) / crossings.length;
  return spread > CROSSING_SLACK_MS;
}

/** Beyond this mean deviation at a crossing, the crossing is worth naming. */
const CROSSING_SLACK_MS = 35;

/**
 * A deterministic pseudo-random source seeded from a string.
 *
 * The Daily Challenge must be identical for the whole day — that is the entire
 * point of the chess.com model it copies — so it cannot use `Math.random`.
 * Seeding from the day key makes it stable across restarts without storing it.
 */
export function seededRandom(seed: string): () => number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return () => {
    // xorshift32, which is more than enough for picking a key and a tempo.
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    return ((hash >>> 0) % 100000) / 100000;
  };
}

export interface DailyChallenge {
  readonly instance: DrillInstance;
  readonly day: DayKey;
  /** Bonus multiplier for a clean first attempt. */
  readonly cleanBonus: number;
}

/**
 * The Daily Challenge for a day.
 *
 * Same for the whole day, ~3 minutes, streak-critical. Difficulty is bounded to
 * the lower half of the ladder so the streak never hinges on a tempo the player
 * cannot reach — a daily task that becomes impossible is a daily task that ends
 * the streak permanently.
 */
export function dailyChallenge(day: DayKey, unlockedKeys: readonly PitchClass[] = STARTER_KEYS): DailyChallenge {
  const random = seededRandom(day);
  const keys = unlockedKeys.length > 0 ? unlockedKeys : STARTER_KEYS;

  const tonic = keys[Math.floor(random() * keys.length)] ?? 0;
  const hand: Hand = random() < 0.5 ? 'right' : 'left';

  // Quarter and eighth notes at 60–100 bpm: demanding enough to be practice,
  // reachable enough to be a daily.
  const subdivisions: Subdivision[] = ['quarter', 'eighth'];
  const subdivision = subdivisions[Math.floor(random() * subdivisions.length)] ?? 'quarter';
  const tempos = TEMPO_LADDER.filter((t) => t <= 100);
  const bpm = tempos[Math.floor(random() * tempos.length)] ?? 80;

  return {
    instance: makeInstance({ tonic, hand, bpm, subdivision }),
    day,
    cleanBonus: 1.5,
  };
}

export interface Quest {
  readonly instance: DrillInstance;
  /** Why this quest was chosen, shown on the card. */
  readonly reason: string;
}

/**
 * Picks the day's quests using the SRS scheduler.
 *
 * Cells the player has never touched surface as new material; cells that are
 * both stale and weak surface as review. The reason string is shown on the card
 * because "why am I being asked this" is most of what makes a recommendation
 * feel intelligent rather than random.
 */
export function selectQuests(
  cells: readonly MasteryCell[],
  options: { count?: number; today: DayKey; unlockedKeys?: readonly PitchClass[] }
): Quest[] {
  const count = options.count ?? 2;
  const unlocked = options.unlockedKeys ?? STARTER_KEYS;

  // Seed the grid so a brand-new player still gets a sensible pair.
  const candidates = cells.length > 0 ? cells : seedCells(unlocked);

  const random = seededRandom(`${options.today}:quests`);
  const selected = selectQuestCells(candidates, { count, today: options.today, random });

  return selected.map((cell) => {
    const parsed = parseCellId(cell.id);
    const bpm = suggestedBpm(cell);

    return {
      instance: makeInstance({
        tonic: parsed.tonic,
        hand: parsed.hand,
        bpm,
        subdivision: 'quarter',
        // Carried through, so a blues cell surfaced by the scheduler produces a
        // blues quest rather than silently becoming a major-scale one.
        drillId: parsed.drillId,
      }),
      reason:
        cell.attempts === 0
          ? 'New ground — first time in this key.'
          : cell.meanComposite < 80
            ? 'Worth another pass. This one is still shaky.'
            : 'Keeping it fresh so it does not slip.',
    };
  });
}

/**
 * Tempo to suggest for a cell.
 *
 * Starts at the bottom of the ladder for new material and otherwise sits just
 * above the player's best pass — the "edge of your ability" principle, which is
 * where practice actually produces improvement.
 */
export function suggestedBpm(cell: MasteryCell): number {
  if (cell.attempts === 0 || cell.bestBpm === 0) return TEMPO_LADDER[0] ?? 60;

  const index = TEMPO_LADDER.indexOf(cell.bestBpm);
  if (index === -1) return cell.bestBpm;

  // Push up a rung only once the cell is genuinely solid.
  const next = cell.meanComposite >= 88 ? index + 1 : index;
  return TEMPO_LADDER[Math.min(next, TEMPO_LADDER.length - 1)] ?? cell.bestBpm;
}

/** Builds empty cells for the unlocked keys, both hands. */
export function seedCells(keys: readonly PitchClass[] = STARTER_KEYS): MasteryCell[] {
  const hands: Hand[] = ['right', 'left'];
  const cells: MasteryCell[] = [];

  for (const tonic of keys) {
    for (const hand of hands) {
      cells.push({
        id: cellId(SCALE_RUNNER_ID, tonic, hand),
        tier: 'none',
        meanComposite: 0,
        attempts: 0,
        lastPracticedDay: null,
        bestBpm: 0,
      });
    }
  }

  return cells;
}

/** Splits a cell id back into its coordinates. */
export function parseCellId(id: string): { drillId: string; tonic: PitchClass; hand: Hand } {
  const [drillId = SCALE_RUNNER_ID, tonicText = '0', handText = 'right'] = id.split(':');
  const tonic = Number.parseInt(tonicText, 10);

  return {
    drillId,
    tonic: Number.isFinite(tonic) ? pitchClassOf(tonic) : 0,
    hand: handText === 'left' ? 'left' : 'right',
  };
}

/** Every mastery cell for the full 12-key grid, for the mastery screen. */
export function allCells(): MasteryCell[] {
  return seedCells(circleOfFifths());
}

/** The full ladder, for the tempo picker. */
export const LADDER = difficultyLadder();

export { SUBDIVISION_ORDER, TEMPO_LADDER };
