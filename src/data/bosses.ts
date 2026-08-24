/**
 * The boss roster.
 *
 * `core/battle/boss` knows how to *generate* a boss but owns no randomness: it
 * takes a seeded source as an argument, the same way the rest of `core/` takes a
 * clock. This module is where that argument comes from — it hands over
 * `seededRandom` from `data/drills`, so the whole app has exactly one
 * pseudo-random source and the Daily Challenge and a boss fight cannot end up
 * with two subtly different ideas of what "seeded" means.
 *
 * Bosses are *generated*, not transcribed. The chords come from
 * `progressionInKey` and `diatonicChord` over `core/theory`, so a boss in Bb is
 * spelled with flats because the key says so, not because someone typed it that
 * way.
 *
 * ## Scope fence
 *
 * Nothing here registers a drill id or a mastery cell. Battle awards XP only —
 * no stars, no personal bests, no streak. A boss is content, and `cellId` is a
 * strict three-part `drillId:tonic:hand` that two independent parsers depend on;
 * inventing a fourth kind of id would silently drop attempts from the stats
 * layer. There is deliberately no code path from a boss to `recordAttempt`.
 */

import type { PitchClass } from '../core/theory/pitch';
import {
  DEFAULT_PHASE_COUNT,
  generateBoss,
  type Boss,
  type BossOptions,
} from '../core/battle/boss';
import { seededRandom } from './drills';

/**
 * The seed for a boss the player picked from the roster.
 *
 * Namespaced rather than bare, so a boss seeded `daily-2026-01-15` cannot
 * collide with the Daily Challenge drawn from the same day key. `seededRandom`
 * hashes the whole string, so the prefix genuinely changes the stream.
 */
export function bossSeed(id: string): string {
  return `boss:${id}`;
}

/**
 * A boss the player can choose, before it is generated.
 *
 * The roster is fixed and the *fights* are generated, which is the combination
 * that makes a boss both recognisable and re-playable: "Chrome Cadence" is the
 * same fight every time it is entered, because its seed does not move.
 */
export interface BossEntry {
  readonly id: string;
  /** Short description of what this fight demands. Coaching register. */
  readonly summary: string;
  /** Forced key, or `null` to let the seed choose one. */
  readonly key: PitchClass | null;
  readonly phaseCount: number;
}

/**
 * The roster.
 *
 * Three entries, ordered by how much vocabulary they ask for. Kept small on
 * purpose: Battle is a test of chords the player is being taught, and a roster
 * of twenty generated bosses would be twenty variations on the same three
 * demands wearing different names.
 *
 * Keys are forced for the first two so a player can meet a boss in a key they
 * are actually working on, and left to the seed for the third so the roster is
 * not entirely predictable.
 */
export const BOSSES: readonly BossEntry[] = [
  {
    id: 'chrome-cadence',
    summary: 'Opens on one shape, then turns. Three phases in C.',
    key: 0,
    phaseCount: DEFAULT_PHASE_COUNT,
  },
  {
    id: 'neon-turnaround',
    summary: 'Progressions from the first phase. Three phases in G.',
    key: 7,
    phaseCount: DEFAULT_PHASE_COUNT,
  },
  {
    id: 'static-refrain',
    summary: 'Four phases, and the key is whatever the seed rolled.',
    key: null,
    phaseCount: 4,
  },
];

/** Looks a roster entry up by id. */
export function findBossEntry(id: string): BossEntry | null {
  return BOSSES.find((entry) => entry.id === id) ?? null;
}

/**
 * Builds the fight for a roster entry.
 *
 * Deterministic: the same entry always yields the same boss, because the seed is
 * derived from its id and nothing else. That is what makes a boss a *place* the
 * player can return to and get better at, rather than a fresh roll each time.
 */
export function bossFor(entry: BossEntry): Boss {
  const options: BossOptions = {
    phaseCount: entry.phaseCount,
    ...(entry.key === null ? {} : { key: entry.key }),
  };

  return generateBoss(bossSeed(entry.id), seededRandom, options);
}

/** Builds a boss straight from a seed, for tests and for a future daily boss. */
export function bossFromSeed(seed: string, options: BossOptions = {}): Boss {
  return generateBoss(seed, seededRandom, options);
}

/** The first roster entry, which is where a player with no history starts. */
export function defaultBossEntry(): BossEntry {
  const first = BOSSES[0];
  if (first === undefined) throw new Error('The boss roster is empty');
  return first;
}
