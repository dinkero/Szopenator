import { describe, expect, it } from 'vitest';
import { circleOfFifths } from '../core/theory/scale';
import { cellId, type MasteryCell, type MasteryTier } from '../core/progression/mastery';
import { BLUES_SCALE_ID, SCALE_RUNNER_ID, STARTER_KEYS, certifiesMastery } from './drills';
import { CHUNK_DRILL_ID } from './chunkDrills';
import {
  FLAT_KEYS,
  SHARP_KEYS,
  SKILL_BRANCHES,
  SKILL_TREE,
  builtDrillIds,
  findSkillNode,
  masteryEntries,
  nodesInBranch,
  skillTreeView,
  unlockedKeys,
} from './skillTree';

function cell(tonic: number, hand: string, tier: MasteryTier): MasteryCell {
  return {
    id: cellId(SCALE_RUNNER_ID, tonic, hand),
    tier,
    meanComposite: 90,
    attempts: 3,
    lastPracticedDay: '2026-01-15',
    bestBpm: 100,
  };
}

/** Bronze in both hands for a list of keys. */
function bronzeIn(tonics: readonly number[]): MasteryCell[] {
  return tonics.flatMap((tonic) => [cell(tonic, 'right', 'bronze'), cell(tonic, 'left', 'bronze')]);
}

describe('tree structure', () => {
  it('covers all six branches from the plan', () => {
    expect(SKILL_BRANCHES.map((b) => b.id)).toEqual([
      'foundation',
      'scales',
      'harmony',
      'blues',
      'songcraft',
      'ear',
    ]);
  });

  it('gives every branch at least one node', () => {
    for (const branch of SKILL_BRANCHES) {
      expect(nodesInBranch(branch.id).length).toBeGreaterThan(0);
    }
  });

  it('assigns every node to a real branch', () => {
    const branchIds = new Set(SKILL_BRANCHES.map((b) => b.id));
    for (const node of SKILL_TREE) {
      expect(branchIds.has(node.branchId)).toBe(true);
    }
  });

  it('uses unique node ids', () => {
    expect(new Set(SKILL_TREE.map((n) => n.id)).size).toBe(SKILL_TREE.length);
  });

  it('points every prerequisite at a node that exists', () => {
    // A dangling prerequisite would lock a node permanently with no way to see why.
    const ids = new Set(SKILL_TREE.map((n) => n.id));
    for (const node of SKILL_TREE) {
      for (const required of node.requires) {
        expect(ids.has(required)).toBe(true);
      }
    }
  });

  it('has no dependency cycles', () => {
    const requires = new Map(SKILL_TREE.map((n) => [n.id, n.requires]));
    const state = new Map<string, 'open' | 'done'>();

    const walk = (id: string): void => {
      const seen = state.get(id);
      if (seen === 'done') return;
      expect(seen).not.toBe('open');
      state.set(id, 'open');
      for (const next of requires.get(id) ?? []) walk(next);
      state.set(id, 'done');
    };

    for (const node of SKILL_TREE) walk(node.id);
  });

  it('gives every node a name and a summary', () => {
    for (const node of SKILL_TREE) {
      expect(node.name.length).toBeGreaterThan(0);
      expect(node.summary.length).toBeGreaterThan(0);
    }
  });

  it('has at least one node open from the very start', () => {
    // A tree where nothing is open on a fresh profile is a wall, not a map.
    const view = skillTreeView([], []);
    expect(view.summary.unlocked).toBeGreaterThan(0);
  });

  it('finds a node by id and returns undefined for an unknown one', () => {
    expect(findSkillNode('foundation.geography')?.branchId).toBe('foundation');
    expect(findSkillNode('nope')).toBeUndefined();
  });
});

describe('honesty about drills that do not exist', () => {
  /*
   * These assertions used to read `[SCALE_RUNNER_ID]` exactly, then gained the
   * chunk drill, and now gain the blues scale. Each change was the truth changing,
   * not the test being relaxed: the blues drill runs the same timeline through the
   * same lane, session and scorer as the other two, differing only in the scale
   * shape on it.
   *
   * The property the original test protected — "no node may claim a drill that
   * does not exist" — is asserted below and is stronger than the literal list:
   * every playable node's requirements must resolve to a built drill.
   */
  it('ships Scale Runner, the blues scale and the chunk drill, and nothing else', () => {
    // If this fails a new drill has landed, and the availability flags below need
    // revisiting rather than the test being relaxed.
    expect([...builtDrillIds()].sort()).toEqual(
      [BLUES_SCALE_ID, CHUNK_DRILL_ID, SCALE_RUNNER_ID].sort()
    );
  });

  it('never marks a node playable unless a built drill can actually fill it', () => {
    const built = builtDrillIds();
    for (const node of SKILL_TREE) {
      if (node.availability !== 'playable') continue;
      for (const requirement of node.requirements) {
        if (requirement.drillId === null) continue;
        expect(built.has(requirement.drillId)).toBe(true);
      }
    }
  });

  it('only lets a drill certify mastery if it is genuinely a test of the scale', () => {
    /*
     * The distinction the chunk drill forced into existence. A chunk is five or
     * six notes looped slowly and is attributed to the parent scale's cell, so if
     * it certified, one easy pass would award the whole scale a bronze star, a
     * `bestBpm` and a personal best — and because ghost replay is keyed off that
     * record, the scale's ghost would become a chunk loop.
     *
     * The blues scale certifies, and the reason is the mirror image: it is a whole
     * scale up and back down, graded by the same `scoreAttempt` against the same
     * windows, on cells of its own. Nothing it writes can touch a major-scale
     * star, a major-scale best, or a major-scale ghost.
     */
    expect(certifiesMastery(SCALE_RUNNER_ID)).toBe(true);
    expect(certifiesMastery(BLUES_SCALE_ID)).toBe(true);
    expect(certifiesMastery(CHUNK_DRILL_ID)).toBe(false);
  });

  it('refuses to certify a drill it has never heard of', () => {
    // Defaulting open would mean a future drill silently awards stars before
    // anyone has decided whether it should.
    expect(certifiesMastery('chordQuest')).toBe(false);
    expect(certifiesMastery('')).toBe(false);
  });

  /*
   * This used to assert that *every* harmony, blues, songcraft and ear node was
   * `comingLater`, and the exception below is a deliberate change to what the tree
   * claims, not a way to make the assertion pass.
   *
   * The rule the original test enforced is that a node may not read as playable
   * unless its drill exists. `blues.bluesScale` now has one: `bluesScale` is in
   * `DRILLS`, it certifies, and it plays through the same session and lane as the
   * Scale Runner. Keeping it `comingLater` would have been the dishonest state —
   * a built, tested, star-awarding drill rendered as a grey box.
   *
   * The rule is therefore restated as the property rather than as a branch
   * whitelist, which is strictly stronger: no node anywhere may be playable
   * without a built drill, and every remaining node in those four branches must
   * still say `comingLater`.
   */
  it('never marks a node playable without a built drill behind it', () => {
    const built = builtDrillIds();
    for (const node of SKILL_TREE) {
      if (node.availability !== 'playable') continue;
      const drillIds = node.requirements
        .map((requirement) => requirement.drillId)
        .filter((id): id is string => id !== null);
      for (const id of drillIds) expect(built.has(id)).toBe(true);
    }
  });

  it('marks every harmony, songcraft and ear node as coming later', () => {
    // Those branches need drills 2–6, which are gated behind Scale Runner
    // feeling great on real hardware.
    for (const node of SKILL_TREE) {
      if (['harmony', 'songcraft', 'ear'].includes(node.branchId)) {
        expect(node.availability).toBe('comingLater');
      }
    }
  });

  it('marks the blues scale playable and the rest of its branch as coming later', () => {
    // Exactly one node in the blues branch has a drill. The others need the 12-bar
    // backing and the improvisation scorer, neither of which exists.
    const blues = SKILL_TREE.filter((node) => node.branchId === 'blues');
    const playable = blues.filter((node) => node.availability === 'playable');

    expect(playable.map((node) => node.id)).toEqual(['blues.bluesScale']);
    expect(blues.length).toBeGreaterThan(1);
  });

  it('never leaves a playable node gated behind an unbuilt one', () => {
    /*
     * The trap that put the blues scale out of reach in the first place: it
     * required `blues.twelveBar`, which needs Chord Quest. A playable drill behind
     * an unbuildable prerequisite is unreachable forever, which is worse than
     * being marked "coming later" — it looks live and cannot be opened.
     */
    const byId = new Map(SKILL_TREE.map((node) => [node.id, node]));
    for (const node of SKILL_TREE) {
      if (node.availability !== 'playable') continue;
      for (const required of node.requires) {
        expect(byId.get(required)?.availability).toBe('playable');
      }
    }
  });

  it('never reports an unbuilt node as startable, even when it is open', () => {
    const everything = circleOfFifths().flatMap((tonic) => [
      cell(tonic, 'right', 'gold'),
      cell(tonic, 'left', 'gold'),
    ]);
    const view = skillTreeView(everything, []);

    for (const node of SKILL_TREE) {
      if (node.availability === 'comingLater') {
        expect(view.byId.get(node.id)?.startable).toBe(false);
      }
    }
  });

  it('explains an open-but-unbuilt node as coming later rather than as a dead end', () => {
    const view = skillTreeView([], []);
    const status = view.byId.get('harmony.triads');

    expect(status).toBeDefined();
    expect(status?.requirementSummary.length).toBeGreaterThan(0);
    expect(status?.requirementSummary.toLowerCase()).not.toContain('never');
  });
});

describe('requirements', () => {
  it('gates on mastery stars only, never on XP or level', () => {
    for (const node of SKILL_TREE) {
      for (const requirement of node.requirements) {
        expect(['stars', 'keys']).toContain(requirement.kind);
      }
    }
  });

  it('gives every locked or available node something actionable to read', () => {
    const view = skillTreeView([], []);
    for (const status of view.statuses) {
      if (status.state === 'unlocked') continue;
      expect(status.requirementSummary.length).toBeGreaterThan(0);
    }
  });

  it('never mentions staves or clefs', () => {
    // No staff notation in v1, on any screen, in any tooltip.
    const view = skillTreeView([], []);
    for (const status of view.statuses) {
      expect(status.requirementSummary).not.toMatch(/stave|staff|clef/i);
    }
    for (const node of SKILL_TREE) {
      expect(`${node.name} ${node.summary}`).not.toMatch(/stave|staff notation|clef/i);
    }
  });

  it('never uses the Polish H for B natural', () => {
    const view = skillTreeView([], []);
    for (const status of view.statuses) {
      expect(status.requirementSummary).not.toMatch(/\bH\s+major\b/);
    }
  });

  it('spells the flat keys with flats in its requirement text', () => {
    const summary = skillTreeView([], []).byId.get('scales.flatKeys')?.requirementSummary ?? '';
    expect(summary).toContain('Bb major');
    expect(summary).toContain('Eb major');
    expect(summary).not.toContain('A# major');
  });

  it('names the blues requirement as blues, not as a major scale', () => {
    // Otherwise the node would ask for "C major" while counting blues cells, and
    // the player would earn the star for the wrong drill.
    const summary = skillTreeView([], []).byId.get('blues.bluesScale')?.requirementSummary ?? '';
    expect(summary).toContain('C blues');
    expect(summary).not.toContain('C major');
  });
});

describe('the blues scale node', () => {
  /** Bronze in both hands for a list of keys, on the blues drill's own cells. */
  function bluesBronzeIn(tonics: readonly number[]): MasteryCell[] {
    return tonics.flatMap((tonic) =>
      (['right', 'left'] as const).map((hand) => ({
        id: cellId(BLUES_SCALE_ID, tonic, hand),
        tier: 'bronze',
        meanComposite: 88,
        attempts: 3,
        lastPracticedDay: '2026-01-15',
        bestBpm: 80,
      }))
    );
  }

  it('is available once the starter keys are open', () => {
    const view = skillTreeView(bronzeIn(STARTER_KEYS), []);
    expect(view.byId.get('blues.bluesScale')?.state).not.toBe('locked');
  });

  it('is startable, so the drill behind it is reachable', () => {
    const view = skillTreeView(bronzeIn(STARTER_KEYS), []);
    expect(view.byId.get('blues.bluesScale')?.startable).toBe(true);
  });

  it('does not open from major-scale stars', () => {
    /*
     * The core of why the blues drill has its own drill id. If blues runs reused
     * `scaleRunner:0:right`, gold in C major would open the blues node — and a
     * blues pass would have awarded C major's star on the way. The two skills are
     * separate cells precisely so neither can be earned by playing the other.
     */
    const everyMajorKeyGold = circleOfFifths().flatMap((tonic) => [
      cell(tonic, 'right', 'gold'),
      cell(tonic, 'left', 'gold'),
    ]);
    const view = skillTreeView(everyMajorKeyGold, []);
    expect(view.byId.get('blues.bluesScale')?.state).toBe('available');
  });

  it('opens on blues stars in the starter keys', () => {
    const view = skillTreeView([...bronzeIn(STARTER_KEYS), ...bluesBronzeIn(STARTER_KEYS)], []);
    expect(view.byId.get('blues.bluesScale')?.state).toBe('unlocked');
  });

  it('still gates the rest of the blues branch behind it', () => {
    const view = skillTreeView([], []);
    expect(view.byId.get('blues.leftHand')?.state).toBe('locked');
  });
});

describe('unlock progression', () => {
  it('opens the starter-keys node once C, G and F are bronze', () => {
    const view = skillTreeView(bronzeIn(STARTER_KEYS), []);
    expect(view.byId.get('foundation.threeKeys')?.state).toBe('unlocked');
  });

  it('keeps the starter-keys node closed when one key is missing', () => {
    const view = skillTreeView(bronzeIn([0, 7]), []);
    const status = view.byId.get('foundation.threeKeys');

    expect(status?.state).toBe('available');
    expect(status?.requirementSummary).toContain('F major');
  });

  it('locks the sharp-keys node behind the starter keys', () => {
    const view = skillTreeView([], []);
    expect(view.byId.get('scales.sharpKeys')?.state).toBe('locked');
    expect(view.byId.get('scales.sharpKeys')?.blockedBy).toContain('C, G and F');
  });

  it('opens the sharp-keys node once the starters and the sharps are bronze', () => {
    const view = skillTreeView(bronzeIn([...STARTER_KEYS, ...SHARP_KEYS]), []);
    expect(view.byId.get('scales.sharpKeys')?.state).toBe('unlocked');
  });

  it('needs both hands for the both-hands node', () => {
    const rightOnly = STARTER_KEYS.map((tonic) => cell(tonic, 'right', 'bronze'));
    const view = skillTreeView(rightOnly, []);

    expect(view.byId.get('foundation.bothHands')?.state).not.toBe('unlocked');
    expect(view.byId.get('foundation.bothHands')?.requirementSummary).toContain('both hands');
  });

  it('opens all twelve keys once every key is bronze', () => {
    const view = skillTreeView(bronzeIn(circleOfFifths()), []);
    expect(view.byId.get('scales.twelveKeys')?.state).toBe('unlocked');
  });

  it('does not open the gold node from bronze stars alone', () => {
    const view = skillTreeView(bronzeIn(circleOfFifths()), []);
    expect(view.byId.get('scales.goldStandard')?.state).not.toBe('unlocked');
  });

  it('opens the gold node with four golds and the tempo node behind it', () => {
    const cells = [
      ...bronzeIn(circleOfFifths()),
      ...[0, 7, 5, 2].flatMap((tonic) => [
        cell(tonic, 'right', 'gold'),
        cell(tonic, 'left', 'gold'),
      ]),
    ];
    const view = skillTreeView(cells, []);

    expect(view.byId.get('scales.upTempo')?.state).toBe('unlocked');
    expect(view.byId.get('scales.goldStandard')?.state).toBe('unlocked');
  });

  it('honours a persisted unlock the current grid would not justify', () => {
    const view = skillTreeView([], ['scales.goldStandard']);
    expect(view.byId.get('scales.goldStandard')?.state).toBe('unlocked');
  });

  it('summarises the tree', () => {
    const view = skillTreeView([], []);
    expect(view.summary.total).toBe(SKILL_TREE.length);
    expect(view.summary.unlocked + view.summary.available + view.summary.locked).toBe(
      SKILL_TREE.length
    );
  });
});

describe('masteryEntries', () => {
  it('splits cell ids into coordinates', () => {
    const entries = masteryEntries([cell(10, 'left', 'silver')]);
    expect(entries[0]).toEqual({
      drillId: SCALE_RUNNER_ID,
      tonic: 10,
      hand: 'left',
      tier: 'silver',
    });
  });

  it('handles an empty grid', () => {
    expect(masteryEntries([])).toEqual([]);
  });
});

describe('unlockedKeys', () => {
  it('starts with C, G and F', () => {
    expect(unlockedKeys([]).sort((a, b) => a - b)).toEqual([...STARTER_KEYS].sort((a, b) => a - b));
  });

  it('widens with the sharp-keys node', () => {
    const keys = unlockedKeys(['scales.sharpKeys']);
    for (const key of SHARP_KEYS) expect(keys).toContain(key);
  });

  it('widens with the flat-keys node', () => {
    const keys = unlockedKeys(['scales.flatKeys']);
    for (const key of FLAT_KEYS) expect(keys).toContain(key);
  });

  it('opens all twelve at the twelve-keys node', () => {
    expect(unlockedKeys(['scales.twelveKeys'])).toHaveLength(12);
  });

  it('never returns duplicates', () => {
    const keys = unlockedKeys(['scales.sharpKeys', 'scales.flatKeys']);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
