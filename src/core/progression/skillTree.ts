/**
 * Skill-tree unlock logic.
 *
 * Nodes gate on **mastery stars, not raw XP**. That distinction is the whole
 * point of the tree: XP accumulates from time spent, so an XP gate only asks the
 * player to grind. A star gate asks them to actually play something to a
 * standard, in a specific key, with a specific hand. Levelling up is the reward
 * curve; the tree is the curriculum.
 *
 * Two further rules shape this module:
 *
 *  1. **Every locked node states what would open it.** A locked node with no
 *     stated requirement is just a wall, so requirement progress is computed for
 *     every node in every state — locked, available and unlocked alike — and the
 *     text is generated from the requirement rather than hand-written, so it can
 *     never drift out of date.
 *  2. **A node that is unlocked stays unlocked.** Mastery is never lost, and the
 *     persisted unlock set is honoured even if the requirement definitions later
 *     change. Re-locking something the player was already told they had opened
 *     would be the single most demoralising bug the tree could have.
 *
 * Pure module: it knows nothing about cell-id string formats, drill catalogues
 * or React. Callers hand it a flat mastery snapshot and a node list; `data/`
 * owns the curriculum content and the id encoding.
 */

import { keyContext, keyLabel } from '../theory/scale';
import type { ScaleType } from '../theory/scale';
import { bestTier, type MasteryTier } from './mastery';

export type SkillNodeState = 'locked' | 'available' | 'unlocked';

/**
 * Whether the drill behind a node exists yet.
 *
 * Only Scale Runner is built, so most of the tree is honestly marked
 * `comingLater`. It is shown, and it states its requirements, but it must never
 * render as a live button that does nothing.
 */
export type SkillNodeAvailability = 'playable' | 'comingLater';

/**
 * One cell of the mastery grid, flattened.
 *
 * Coordinates are explicit rather than parsed out of a cell id: id formatting is
 * a `data/` concern, and a pure evaluator should not have to know it.
 */
export interface MasteryEntry {
  readonly drillId: string;
  readonly tonic: number;
  readonly hand: string;
  readonly tier: MasteryTier;
}

/** "Earn N stars of at least this tier." */
export interface StarsRequirement {
  readonly kind: 'stars';
  readonly tier: MasteryTier;
  readonly count: number;
  /** Restrict to one drill, or `null` to count the whole grid. */
  readonly drillId: string | null;
  /** Display name of that drill, for the requirement sentence. */
  readonly drillLabel: string | null;
}

/** "Reach this tier in these specific keys." */
export interface KeysRequirement {
  readonly kind: 'keys';
  readonly tier: MasteryTier;
  readonly tonics: readonly number[];
  /** `both` demands each hand separately; `either` accepts one. */
  readonly hands: 'either' | 'both';
  readonly drillId: string | null;
  readonly drillLabel: string | null;
  /**
   * Scale shape the requirement's key names are spelled and labelled for.
   *
   * A key name has no single correct spelling — `spellingForKey` decides it from
   * the scale context, and it forces flats for blues and minor pentatonic
   * regardless of tonic. So a blues requirement listing `Eb blues` must say so
   * through a `ScaleType`, not through a bare pitch class that would come back as
   * `D#` in a sharp context. Defaults to `major`, which every existing
   * requirement means.
   */
  readonly scaleType: ScaleType;
}

export type SkillRequirement = StarsRequirement | KeysRequirement;

export interface SkillTreeNode {
  readonly id: string;
  readonly branchId: string;
  readonly name: string;
  readonly summary: string;
  /** Node ids that must be unlocked before this one can open. */
  readonly requires: readonly string[];
  readonly requirements: readonly SkillRequirement[];
  readonly availability: SkillNodeAvailability;
}

export interface SkillTreeInput {
  readonly mastery: readonly MasteryEntry[];
  /** Node ids already recorded as unlocked in the profile. */
  readonly unlockedNodeIds: readonly string[];
}

export interface RequirementProgress {
  readonly requirement: SkillRequirement;
  readonly met: boolean;
  readonly have: number;
  readonly need: number;
  /** Player-facing sentence: what this asks for, and where they are. */
  readonly text: string;
}

export interface SkillNodeStatus {
  readonly nodeId: string;
  readonly state: SkillNodeState;
  readonly requirements: readonly RequirementProgress[];
  /** Names of prerequisite nodes still closed. */
  readonly blockedBy: readonly string[];
  /** True when this node's own star requirements are all satisfied. */
  readonly starsMet: boolean;
  /**
   * True when the player can practise this node right now.
   *
   * Deliberately *not* "unlocked and playable". An available node is one whose
   * stars have not been earned yet — which is precisely the node the player
   * needs to practise, since playing it is how those stars get earned. Gating
   * the start button on being unlocked would only offer the drill after the work
   * was already done. A `locked` node is excluded because something else must
   * open first, and a `comingLater` node is excluded because its drill does not
   * exist.
   */
  readonly startable: boolean;
  /** One line answering "what do I need to do to open this". */
  readonly requirementSummary: string;
}

/* -------------------------------------------------------------------------- */
/* Requirement constructors                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Builds a star-count requirement.
 *
 * Constructors rather than object literals so the optional fields default to
 * `null` in one place; with `exactOptionalPropertyTypes` an omitted field and an
 * explicit `undefined` are different types, and requirements are written by hand
 * in `data/` dozens of times.
 */
export function starsRequirement(options: {
  tier: MasteryTier;
  count: number;
  drillId?: string;
  drillLabel?: string;
}): StarsRequirement {
  return {
    kind: 'stars',
    tier: options.tier,
    count: Math.max(1, Math.floor(options.count)),
    drillId: options.drillId ?? null,
    drillLabel: options.drillLabel ?? null,
  };
}

/** Builds a specific-keys requirement. */
export function keysRequirement(options: {
  tier: MasteryTier;
  tonics: readonly number[];
  hands?: 'either' | 'both';
  drillId?: string;
  drillLabel?: string;
  scaleType?: ScaleType;
}): KeysRequirement {
  return {
    kind: 'keys',
    tier: options.tier,
    tonics: options.tonics,
    hands: options.hands ?? 'either',
    drillId: options.drillId ?? null,
    drillLabel: options.drillLabel ?? null,
    scaleType: options.scaleType ?? 'major',
  };
}

/* -------------------------------------------------------------------------- */
/* Tier comparison                                                            */
/* -------------------------------------------------------------------------- */

/**
 * True when `actual` is at least `minimum`.
 *
 * Expressed through `bestTier` deliberately: tier ordering lives in exactly one
 * place, so a fourth tier added later cannot rank differently here than it does
 * in the mastery module.
 */
export function tierAtLeast(actual: MasteryTier, minimum: MasteryTier): boolean {
  return bestTier(actual, minimum) === actual;
}

const TIER_WORDS: Readonly<Record<MasteryTier, string>> = {
  none: 'any',
  bronze: 'bronze',
  silver: 'silver',
  gold: 'gold',
};

/* -------------------------------------------------------------------------- */
/* Requirement evaluation                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Key label for a requirement sentence. Letter names only — never notation.
 *
 * `keyLabel` produces both the name and the scale word from one `KeyContext`, so
 * the spelling and the label can never disagree: `Eb blues` rather than the
 * `D# blues` a sharp-spelled name would give, and `Bb major` rather than `A#`.
 */
function scaleKeyLabel(tonic: number, scaleType: ScaleType): string {
  return keyLabel(keyContext(tonic, scaleType));
}

/** "C, G and F" — the Oxford-comma-free list style the copy uses elsewhere. */
function formatList(items: readonly string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0] ?? '';
  const head = items.slice(0, -1).join(', ');
  return `${head} and ${items[items.length - 1] ?? ''}`;
}

function starLabel(count: number, tier: MasteryTier): string {
  return `${count} ${TIER_WORDS[tier]} ${count === 1 ? 'star' : 'stars'}`;
}

function scopeLabel(drillLabel: string | null): string {
  return drillLabel === null ? 'across the grid' : `in ${drillLabel}`;
}

function matchesDrill(entry: MasteryEntry, drillId: string | null): boolean {
  return drillId === null || entry.drillId === drillId;
}

/** How many cells in scope have reached the requested tier. */
function countStars(mastery: readonly MasteryEntry[], requirement: StarsRequirement): number {
  return mastery.filter(
    (entry) => matchesDrill(entry, requirement.drillId) && tierAtLeast(entry.tier, requirement.tier)
  ).length;
}

/** Best tier reached in one key with one hand. */
function tierFor(
  mastery: readonly MasteryEntry[],
  drillId: string | null,
  tonic: number,
  hand: string | null
): MasteryTier {
  let best: MasteryTier = 'none';
  for (const entry of mastery) {
    if (!matchesDrill(entry, drillId)) continue;
    if (entry.tonic !== tonic) continue;
    if (hand !== null && entry.hand !== hand) continue;
    best = bestTier(best, entry.tier);
  }
  return best;
}

/** True when a single key satisfies a keys requirement. */
function keySatisfied(
  mastery: readonly MasteryEntry[],
  requirement: KeysRequirement,
  tonic: number
): boolean {
  if (requirement.hands === 'both') {
    return (
      tierAtLeast(tierFor(mastery, requirement.drillId, tonic, 'right'), requirement.tier) &&
      tierAtLeast(tierFor(mastery, requirement.drillId, tonic, 'left'), requirement.tier)
    );
  }
  return tierAtLeast(tierFor(mastery, requirement.drillId, tonic, null), requirement.tier);
}

/**
 * Grades one requirement against the grid.
 *
 * The sentence is generated here, next to the arithmetic that produced the
 * numbers in it, so the display and the gate can never disagree about what is
 * being asked.
 */
export function evaluateRequirement(
  requirement: SkillRequirement,
  mastery: readonly MasteryEntry[]
): RequirementProgress {
  if (requirement.kind === 'stars') {
    const have = countStars(mastery, requirement);
    const need = requirement.count;
    const met = have >= need;

    return {
      requirement,
      met,
      have,
      need,
      text: met
        ? `${starLabel(need, requirement.tier)} ${scopeLabel(requirement.drillLabel)} — done.`
        : `Earn ${starLabel(need, requirement.tier)} ${scopeLabel(requirement.drillLabel)} — you have ${have}.`,
    };
  }

  const satisfied = requirement.tonics.filter((tonic) => keySatisfied(mastery, requirement, tonic));
  const need = requirement.tonics.length;
  const have = satisfied.length;
  const met = have >= need;
  const handPhrase = requirement.hands === 'both' ? 'with both hands' : 'with either hand';
  const keyList = formatList(
    requirement.tonics.map((tonic) => scaleKeyLabel(tonic, requirement.scaleType))
  );

  return {
    requirement,
    met,
    have,
    need,
    text: met
      ? `${TIER_WORDS[requirement.tier]} in ${keyList} ${handPhrase} — done.`
      : `Reach ${TIER_WORDS[requirement.tier]} in ${keyList} ${handPhrase} — ${have} of ${need} so far.`,
  };
}

/* -------------------------------------------------------------------------- */
/* Tree evaluation                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Grades the whole tree.
 *
 * Prerequisites are resolved by iterating to a fixed point rather than assuming
 * the node list is topologically sorted. Curriculum order is a display concern
 * and will be reshuffled by whoever edits the tree next; unlock correctness must
 * not silently depend on it. A cycle simply fails to open, which is a visible
 * bug in the data rather than an infinite loop at runtime.
 */
export function evaluateSkillTree(
  nodes: readonly SkillTreeNode[],
  input: SkillTreeInput
): SkillNodeStatus[] {
  const persisted = new Set(input.unlockedNodeIds);
  const names = new Map(nodes.map((node) => [node.id, node.name]));

  const progress = new Map<string, RequirementProgress[]>();
  const starsMet = new Map<string, boolean>();

  for (const node of nodes) {
    const graded = node.requirements.map((requirement) =>
      evaluateRequirement(requirement, input.mastery)
    );
    progress.set(node.id, graded);
    starsMet.set(
      node.id,
      graded.every((entry) => entry.met)
    );
  }

  const unlocked = new Set<string>();
  for (const node of nodes) {
    // Sticky: anything the player has already been told is open stays open.
    if (persisted.has(node.id)) unlocked.add(node.id);
  }

  for (let pass = 0; pass <= nodes.length; pass += 1) {
    let changed = false;

    for (const node of nodes) {
      if (unlocked.has(node.id)) continue;
      if (starsMet.get(node.id) !== true) continue;
      if (!node.requires.every((id) => unlocked.has(id))) continue;

      unlocked.add(node.id);
      changed = true;
    }

    if (!changed) break;
  }

  return nodes.map((node) => {
    const requirements = progress.get(node.id) ?? [];
    const blockedBy = node.requires
      .filter((id) => !unlocked.has(id))
      .map((id) => names.get(id) ?? id);

    const isUnlocked = unlocked.has(node.id);
    const state: SkillNodeState = isUnlocked
      ? 'unlocked'
      : blockedBy.length === 0
        ? 'available'
        : 'locked';

    return {
      nodeId: node.id,
      state,
      requirements,
      blockedBy,
      starsMet: starsMet.get(node.id) === true,
      startable: state !== 'locked' && node.availability === 'playable',
      requirementSummary: summariseRequirements({
        state,
        requirements,
        blockedBy,
        availability: node.availability,
      }),
    };
  });
}

/**
 * The one-line answer to "what do I need to do to open this".
 *
 * Unmet star requirements come first because they are the part the player can
 * act on today; a closed prerequisite is only mentioned when there is nothing
 * else standing in the way, otherwise the line turns into a chain of things
 * nobody can read.
 */
function summariseRequirements(input: {
  state: SkillNodeState;
  requirements: readonly RequirementProgress[];
  blockedBy: readonly string[];
  availability: SkillNodeAvailability;
}): string {
  const unmet = input.requirements.filter((entry) => !entry.met);

  if (unmet.length > 0) return unmet.map((entry) => entry.text).join(' ');

  if (input.blockedBy.length > 0) {
    return `Open ${formatList([...input.blockedBy])} first.`;
  }

  if (input.state === 'unlocked' && input.availability === 'comingLater') {
    return 'Open — the drill for this one lands in a later build.';
  }

  if (input.requirements.length === 0) return 'Open from the start.';

  return 'Open. Everything this needed is done.';
}

/** Indexes statuses by node id, for joining against the node definitions. */
export function statusIndex(
  statuses: readonly SkillNodeStatus[]
): ReadonlyMap<string, SkillNodeStatus> {
  return new Map(statuses.map((status) => [status.nodeId, status]));
}

/** Every node id currently open, for persistence. Sorted, so writes are stable. */
export function unlockedNodeIds(nodes: readonly SkillTreeNode[], input: SkillTreeInput): string[] {
  return evaluateSkillTree(nodes, input)
    .filter((status) => status.state === 'unlocked')
    .map((status) => status.nodeId)
    .sort();
}

/**
 * Nodes that just became open and are not yet recorded.
 *
 * The caller persists these and may celebrate them. Returning the delta rather
 * than the whole set is what makes "you unlocked something" a one-time event
 * instead of a badge that reappears on every render.
 */
export function newlyUnlockedNodeIds(
  nodes: readonly SkillTreeNode[],
  input: SkillTreeInput
): string[] {
  const known = new Set(input.unlockedNodeIds);
  return unlockedNodeIds(nodes, input).filter((id) => !known.has(id));
}

export interface SkillTreeSummary {
  readonly total: number;
  readonly unlocked: number;
  readonly available: number;
  readonly locked: number;
  /** Nodes the player can practise right now. */
  readonly startable: number;
  /**
   * Reachable nodes still waiting on a drill that has not been built.
   *
   * Derived rather than counted from availability directly: a node that is not
   * locked and is not startable can only be one whose drill does not exist yet.
   */
  readonly awaitingDrill: number;
}

/** Counts for the tree header. */
export function summariseSkillTree(statuses: readonly SkillNodeStatus[]): SkillTreeSummary {
  let unlocked = 0;
  let available = 0;
  let locked = 0;
  let startable = 0;
  let awaitingDrill = 0;

  for (const status of statuses) {
    if (status.state === 'unlocked') unlocked += 1;
    else if (status.state === 'available') available += 1;
    else locked += 1;

    if (status.startable) startable += 1;
    else if (status.state !== 'locked') awaitingDrill += 1;
  }

  return {
    total: statuses.length,
    unlocked,
    available,
    locked,
    startable,
    awaitingDrill,
  };
}

/**
 * The nodes worth showing as "next".
 *
 * Available nodes come before locked ones, and within each group the node
 * closest to completion comes first — the point is to surface the shortest real
 * step, not the most impressive distant one.
 */
export function nextSteps(statuses: readonly SkillNodeStatus[], limit = 3): SkillNodeStatus[] {
  const candidates = statuses.filter((status) => status.state !== 'unlocked');

  const remaining = (status: SkillNodeStatus): number =>
    status.requirements.reduce(
      (sum, entry) => sum + Math.max(0, entry.need - entry.have),
      status.blockedBy.length * 100
    );

  return [...candidates]
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === 'available' ? -1 : 1;
      return remaining(a) - remaining(b);
    })
    .slice(0, Math.max(0, limit));
}
