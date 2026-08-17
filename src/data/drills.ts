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

import { circleOfFifths, keyContext, keyName } from '../core/theory/scale';
import { pitchClassOf, type PitchClass } from '../core/theory/pitch';
import type { Hand } from '../core/fingering/fingering';
import {
  SUBDIVISION_ORDER,
  TEMPO_LADDER,
  difficultyLadder,
  ladderIndex,
  type Subdivision,
} from '../core/exercise/timeline';
import { cellId, type MasteryCell } from '../core/progression/mastery';
import { selectQuestCells } from '../core/progression/mastery';
import type { DayKey } from '../core/progression/streak';

export const SCALE_RUNNER_ID = 'scaleRunner';

export interface DrillDefinition {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
}

export const DRILLS: readonly DrillDefinition[] = [
  {
    id: SCALE_RUNNER_ID,
    name: 'Scale Runner',
    summary: 'Play the scale with the falling notes. Even touch, steady pulse.',
  },
];

/** A fully specified drill instance the player can start. */
export interface DrillInstance {
  readonly drillId: string;
  readonly tonic: PitchClass;
  readonly hand: Hand;
  readonly bpm: number;
  readonly subdivision: Subdivision;
  readonly octaves: number;
  /** Mastery cell this instance fills. */
  readonly cellId: string;
  /** Display label, e.g. `C major · right hand · 80 bpm`. */
  readonly label: string;
}

/** Keys the curriculum starts with: C, G and F, per the fingering-first plan. */
export const STARTER_KEYS: readonly PitchClass[] = [0, 7, 5];

/** Human-readable label for a drill instance. Letter names only — never notation. */
export function describeInstance(
  tonic: PitchClass,
  hand: Hand,
  bpm: number,
  subdivision: Subdivision
): string {
  const key = keyName(keyContext(tonic, 'major'));
  const handLabel = hand === 'right' ? 'right hand' : 'left hand';
  return `${key} major · ${handLabel} · ${subdivision} · ${bpm} bpm`;
}

/** Builds a drill instance, deriving its cell id and label. */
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

  return {
    drillId,
    tonic,
    hand: options.hand,
    bpm: options.bpm,
    subdivision: options.subdivision,
    octaves: options.octaves ?? 1,
    cellId: cellId(drillId, tonic, options.hand),
    label: describeInstance(tonic, options.hand, options.bpm, options.subdivision),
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
