/**
 * The skill tree: six branches from the plan's curriculum breakdown (§4).
 *
 * Content lives here rather than in `core/` because it is curriculum, not logic.
 * `core/progression/skillTree` decides what is open; this file decides what
 * exists and what it asks for. That split is what lets the curriculum be
 * reordered or extended without touching a tested evaluator.
 *
 * Two honesty rules are enforced by construction, not by discipline:
 *
 *  1. **A node is playable only if its drill is built.** Every node whose drill
 *     has not been built is marked `comingLater`, and the UI must render those as
 *     "coming later" rather than as buttons that look live and do nothing. The
 *     tests assert that no node claims to be playable through a drill that is not
 *     in `DRILLS`.
 *  2. **Nothing gates on XP.** Requirements are mastery-star requirements only,
 *     which is the plan's explicit design: the tree measures what you can play,
 *     the level measures how much you have played.
 *
 * Requirements on `comingLater` nodes are still real and still evaluated. A node
 * that will need silver stars in six keys says so today, so the tree reads as a
 * map of where the game is going rather than a row of grey boxes.
 */

import {
  keysRequirement,
  starsRequirement,
  type MasteryEntry,
  type SkillNodeStatus,
  type SkillTreeNode,
} from '../core/progression/skillTree';
import {
  evaluateSkillTree,
  statusIndex,
  summariseSkillTree,
  type SkillTreeSummary,
} from '../core/progression/skillTree';
import type { MasteryCell } from '../core/progression/mastery';
import { circleOfFifths } from '../core/theory/scale';
import type { PitchClass } from '../core/theory/pitch';
import { BLUES_SCALE_ID, DRILLS, SCALE_RUNNER_ID, STARTER_KEYS, parseCellId } from './drills';

export interface SkillBranch {
  readonly id: string;
  readonly name: string;
  /** Where the branch comes from in the curriculum, for the header. */
  readonly source: string;
  readonly summary: string;
}

export const SKILL_BRANCHES: readonly SkillBranch[] = [
  {
    id: 'foundation',
    name: 'Foundation',
    source: 'Getting started',
    summary: 'Keyboard geography, letter names, and an even touch in C, G and F.',
  },
  {
    id: 'scales',
    name: 'Scales',
    source: 'Part 4, pp. 98–100',
    summary: 'All 12 major keys, then the minors. Hands separate, then together.',
  },
  {
    id: 'harmony',
    name: 'Harmony',
    source: 'Part 1',
    summary: 'Triads through inversions, sevenths, extensions and bass voicings.',
  },
  {
    id: 'blues',
    name: 'Blues',
    source: 'Part 2',
    summary: 'The 12-bar form, the blues scale, left-hand patterns and riffs.',
  },
  {
    id: 'songcraft',
    name: 'Songcraft',
    source: 'Part 3',
    summary: 'Chord charts, comping rhythms, vamps and grooves.',
  },
  {
    id: 'ear',
    name: 'Ear',
    source: 'Part 4',
    summary: 'Intervals, chord quality, and playing back what you hear.',
  },
] as const;

const SCALE_RUNNER_LABEL = 'Scale Runner';
const BLUES_SCALE_LABEL = 'Blues Scale';

/** Sharp keys beyond the starters, in circle-of-fifths order: D, A, E, B. */
const SHARP_KEYS: readonly PitchClass[] = [2, 9, 4, 11];

/** Flat keys beyond F: Bb, Eb, Ab, Db, and F# to close the circle. */
const FLAT_KEYS: readonly PitchClass[] = [10, 3, 8, 1, 6];

/**
 * The tree.
 *
 * Order within the array is display order. The evaluator resolves prerequisites
 * to a fixed point rather than trusting this order, so a future rearrangement
 * cannot break unlocking — but keeping it roughly topological keeps the screen
 * readable.
 */
export const SKILL_TREE: readonly SkillTreeNode[] = [
  /* ---------------------------------------------------------------- Foundation */
  {
    id: 'foundation.geography',
    branchId: 'foundation',
    name: 'Keyboard geography',
    summary: 'Find any letter name on the 88 keys without counting up from C. Open from the start.',
    requires: [],
    requirements: [],
    availability: 'playable',
  },
  {
    id: 'foundation.firstScale',
    branchId: 'foundation',
    name: 'First scale',
    summary: 'One octave of C major, one hand, slow, with the prescribed fingering.',
    requires: ['foundation.geography'],
    requirements: [],
    availability: 'playable',
  },
  {
    id: 'foundation.threeKeys',
    branchId: 'foundation',
    name: 'C, G and F',
    summary: 'The three keys the curriculum starts in, each certified at a slow tempo.',
    requires: ['foundation.firstScale'],
    requirements: [
      keysRequirement({
        tier: 'bronze',
        tonics: STARTER_KEYS,
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'playable',
  },
  {
    id: 'foundation.evenness',
    branchId: 'foundation',
    name: 'Even touch',
    summary:
      'Same weight on every note, through the thumb-under crossings. This is the technical goal the whole ladder serves.',
    requires: ['foundation.threeKeys'],
    requirements: [
      starsRequirement({
        tier: 'silver',
        count: 2,
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'playable',
  },
  {
    id: 'foundation.bothHands',
    branchId: 'foundation',
    name: 'Both hands',
    summary: 'Each of the starter keys with the left hand as well as the right.',
    requires: ['foundation.threeKeys'],
    requirements: [
      keysRequirement({
        tier: 'bronze',
        tonics: STARTER_KEYS,
        hands: 'both',
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'playable',
  },

  /* -------------------------------------------------------------------- Scales */
  {
    id: 'scales.sharpKeys',
    branchId: 'scales',
    name: 'Sharp keys',
    summary: 'D, A, E and B major. New crossing points, same even touch.',
    requires: ['foundation.threeKeys'],
    requirements: [
      keysRequirement({
        tier: 'bronze',
        tonics: SHARP_KEYS,
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'playable',
  },
  {
    id: 'scales.flatKeys',
    branchId: 'scales',
    name: 'Flat keys',
    summary: 'Bb, Eb, Ab, Db and F# major — the thumb has to dodge the black notes.',
    requires: ['foundation.threeKeys'],
    requirements: [
      keysRequirement({
        tier: 'bronze',
        tonics: FLAT_KEYS,
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'playable',
  },
  {
    id: 'scales.twelveKeys',
    branchId: 'scales',
    name: 'All twelve keys',
    summary: 'Every major key certified. No more getting trapped in the comfortable ones.',
    requires: ['scales.sharpKeys', 'scales.flatKeys'],
    requirements: [
      starsRequirement({
        tier: 'bronze',
        count: 12,
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'playable',
  },
  {
    id: 'scales.upTempo',
    branchId: 'scales',
    name: 'Up to tempo',
    summary: 'Silver in six keys: grade A at 100 bpm or better.',
    requires: ['scales.twelveKeys'],
    requirements: [
      starsRequirement({
        tier: 'silver',
        count: 6,
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'playable',
  },
  {
    id: 'scales.goldStandard',
    branchId: 'scales',
    name: 'Gold standard',
    summary: 'Grade S at 120 bpm with evenness above 85, in four keys.',
    requires: ['scales.upTempo'],
    requirements: [
      starsRequirement({
        tier: 'gold',
        count: 4,
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'playable',
  },
  {
    id: 'scales.minorScales',
    branchId: 'scales',
    name: 'Minor scales',
    summary: 'Natural and harmonic minor. Needs a drill that can prescribe both forms.',
    requires: ['scales.twelveKeys'],
    requirements: [
      starsRequirement({
        tier: 'silver',
        count: 8,
        drillId: SCALE_RUNNER_ID,
        drillLabel: SCALE_RUNNER_LABEL,
      }),
    ],
    availability: 'comingLater',
  },
  {
    id: 'scales.chunkDrills',
    branchId: 'scales',
    name: 'Chunk drills',
    summary:
      'Isolate one thumb-under crossing and loop it. Deep practice, right at the edge of what you can do.',
    /*
     * Moved off the starter keys rather than staying behind `scales.upTempo`.
     *
     * Isolating a crossing is a *remedy*, and gating it behind silver stars in
     * six keys put it out of reach of exactly the player it helps most — someone
     * whose crossings are the reason they cannot get the scale up to tempo. The
     * results card already coaches "back up and nail the crossing"; the drill
     * that does that has to be reachable when the advice is given.
     *
     * No star requirement of its own: a chunk drill certifies nothing (see
     * `certifiesMastery` in `./drills`), so gating it on stars would ask the
     * player to earn stars in order to unlock practice that cannot award any.
     */
    requires: ['foundation.firstScale'],
    requirements: [],
    availability: 'playable',
  },

  /* ------------------------------------------------------------------ Harmony */
  {
    id: 'harmony.triads',
    branchId: 'harmony',
    name: 'Triads',
    summary: 'Major and minor triads in every key, played from the chord symbol.',
    requires: ['foundation.threeKeys'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'harmony.inversions',
    branchId: 'harmony',
    name: 'Inversions',
    summary: 'The same triad, three shapes, climbing the keyboard.',
    requires: ['harmony.triads'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'harmony.dominant7',
    branchId: 'harmony',
    name: 'Dominant 7ths',
    summary: 'The dominant seventh and its resolution — the engine of most music you like.',
    requires: ['harmony.inversions'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'harmony.extensions',
    branchId: 'harmony',
    name: 'Extensions',
    summary: '6ths, 9ths, sus4, augmented, diminished 7th and minor 7ths.',
    requires: ['harmony.dominant7'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'harmony.bassVoicings',
    branchId: 'harmony',
    name: 'Bass voicings',
    summary: 'Slash chords: C/D, Dm7/G, and why they sound better than the plain shape.',
    requires: ['harmony.extensions'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'harmony.romanNumerals',
    branchId: 'harmony',
    name: 'I–IV–V and transposition',
    summary: 'Read a progression by number, then play it in any key on request.',
    requires: ['harmony.dominant7'],
    requirements: [],
    availability: 'comingLater',
  },

  /* -------------------------------------------------------------------- Blues */
  {
    id: 'blues.twelveBar',
    branchId: 'blues',
    name: '12-bar form',
    summary: 'The form itself, then its common variations.',
    requires: ['harmony.dominant7'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'blues.bluesScale',
    branchId: 'blues',
    name: 'Blues scale',
    summary:
      'The blues scale in C, G and F — spelled with flats, as the material spells it. No prescribed fingering: this one is played by ear and by shape.',
    /*
     * Moved off `blues.twelveBar` and off `comingLater`, and both moves need
     * stating because they change what this branch claims.
     *
     * Off `comingLater`: the drill exists now. `core/theory/scale` has had the
     * blues intervals and the always-flat spelling rule for as long as the major
     * scale has, and `core/exercise/timeline` already returns null fingers and no
     * crossings for a non-major shape. Nothing was missing but a drill id and a
     * `scaleType` threaded through — the same shape of gap the chunk drill had.
     *
     * Off `blues.twelveBar`: that node needs Chord Quest, which does not exist, so
     * gating the blues scale behind it would leave a *built and playable* drill
     * permanently unreachable behind an unbuilt one. It now sits behind the
     * starter keys instead, which is the honest prerequisite — the material
     * teaches the blues scale to players who can find their way around C, G and
     * F, not to players who have already mastered dominant sevenths.
     *
     * `blues.leftHand` keeps requiring this node, so the branch order downstream
     * is unchanged.
     */
    requires: ['foundation.threeKeys'],
    requirements: [
      keysRequirement({
        tier: 'bronze',
        tonics: STARTER_KEYS,
        drillId: BLUES_SCALE_ID,
        drillLabel: BLUES_SCALE_LABEL,
        // Blues cells, not major ones — a different drill id means a different
        // set of cells, so bronze in C major does not open this.
        scaleType: 'blues',
      }),
    ],
    availability: 'playable',
  },
  {
    id: 'blues.leftHand',
    branchId: 'blues',
    name: 'Left-hand patterns',
    summary: 'Walking patterns and hand independence while the right hand improvises.',
    requires: ['blues.bluesScale'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'blues.riffs',
    branchId: 'blues',
    name: 'Grace notes and riffs',
    summary: 'The crushed note, the repeated figure, and phrasing that goes somewhere.',
    requires: ['blues.leftHand'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'blues.puttingItTogether',
    branchId: 'blues',
    name: 'Putting it together',
    summary: 'Free improvisation over a generated 12-bar backing.',
    requires: ['blues.riffs'],
    requirements: [],
    availability: 'comingLater',
  },

  /* ---------------------------------------------------------------- Songcraft */
  {
    id: 'songcraft.chordCharts',
    branchId: 'songcraft',
    name: 'Chord charts',
    summary:
      'Lead-sheet style charts shown as chord symbols over a keyboard diagram — letter names, no notation.',
    requires: ['harmony.extensions'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'songcraft.comping',
    branchId: 'songcraft',
    name: 'Comping rhythms',
    summary: 'Accompaniment patterns that sit in the groove instead of on top of it.',
    requires: ['songcraft.chordCharts'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'songcraft.vamps',
    branchId: 'songcraft',
    name: 'Vamps and grooves',
    summary: 'Loop a two-chord vamp and make it interesting for a full minute.',
    requires: ['songcraft.comping'],
    requirements: [],
    availability: 'comingLater',
  },

  /* --------------------------------------------------------------------- Ear */
  {
    id: 'ear.intervals',
    branchId: 'ear',
    name: 'Interval ID',
    summary: 'Name the distance between two notes by ear.',
    requires: ['foundation.threeKeys'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'ear.chordQuality',
    branchId: 'ear',
    name: 'Chord quality ID',
    summary: 'Major, minor, dominant or diminished — from the sound alone.',
    requires: ['ear.intervals', 'harmony.triads'],
    requirements: [],
    availability: 'comingLater',
  },
  {
    id: 'ear.playback',
    branchId: 'ear',
    name: 'Play it back',
    summary: 'Hear a phrase, play it back. Note count, then interval width, then harmony.',
    requires: ['ear.chordQuality'],
    requirements: [],
    availability: 'comingLater',
  },
] as const;

/* -------------------------------------------------------------------------- */
/* Adapters                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Flattens the profile's mastery grid into the shape the evaluator wants.
 *
 * Cell-id parsing lives here because the id format is a `data/` concern; the
 * pure evaluator takes explicit coordinates so it never has to know that a cell
 * id happens to be a colon-joined string.
 */
export function masteryEntries(cells: readonly MasteryCell[]): MasteryEntry[] {
  return cells.map((cell) => {
    const parsed = parseCellId(cell.id);
    return {
      drillId: parsed.drillId,
      tonic: parsed.tonic,
      hand: parsed.hand,
      tier: cell.tier,
    };
  });
}

export interface SkillTreeView {
  readonly statuses: readonly SkillNodeStatus[];
  readonly byId: ReadonlyMap<string, SkillNodeStatus>;
  readonly summary: SkillTreeSummary;
}

/** Evaluates the real tree against a profile's grid. */
export function skillTreeView(
  cells: readonly MasteryCell[],
  unlockedNodeIds: readonly string[]
): SkillTreeView {
  const statuses = evaluateSkillTree(SKILL_TREE, {
    mastery: masteryEntries(cells),
    unlockedNodeIds,
  });

  return {
    statuses,
    byId: statusIndex(statuses),
    summary: summariseSkillTree(statuses),
  };
}

/** Nodes belonging to one branch, in display order. */
export function nodesInBranch(branchId: string): SkillTreeNode[] {
  return SKILL_TREE.filter((node) => node.branchId === branchId);
}

/** Looks a node up by id. */
export function findSkillNode(id: string): SkillTreeNode | undefined {
  return SKILL_TREE.find((node) => node.id === id);
}

/** Drill ids that actually exist, for the honesty checks and the UI. */
export function builtDrillIds(): Set<string> {
  return new Set(DRILLS.map((drill) => drill.id));
}

/**
 * Keys the player has opened, for the daily challenge and quest pickers.
 *
 * Unlocking a key branch widens the rotation, which is the mechanism behind the
 * plan's "key variety" goal: the tree is what stops the player living in C major
 * forever. Starter keys are always included so a brand-new profile still has
 * somewhere to play.
 */
export function unlockedKeys(unlockedNodeIds: readonly string[]): PitchClass[] {
  const open = new Set(unlockedNodeIds);
  if (open.has('scales.twelveKeys')) return circleOfFifths();

  const keys = new Set<PitchClass>(STARTER_KEYS);
  if (open.has('scales.sharpKeys')) for (const key of SHARP_KEYS) keys.add(key);
  if (open.has('scales.flatKeys')) for (const key of FLAT_KEYS) keys.add(key);

  return [...keys];
}

export { SHARP_KEYS, FLAT_KEYS };
