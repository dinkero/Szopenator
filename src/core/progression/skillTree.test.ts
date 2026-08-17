import { describe, expect, it } from 'vitest';
import type { MasteryTier } from './mastery';
import {
  evaluateRequirement,
  evaluateSkillTree,
  keysRequirement,
  newlyUnlockedNodeIds,
  nextSteps,
  starsRequirement,
  statusIndex,
  summariseSkillTree,
  tierAtLeast,
  unlockedNodeIds,
  type MasteryEntry,
  type SkillNodeStatus,
  type SkillTreeNode,
} from './skillTree';

const DRILL = 'scaleRunner';

function entry(tonic: number, hand: string, tier: MasteryTier, drillId = DRILL): MasteryEntry {
  return { drillId, tonic, hand, tier };
}

function node(id: string, overrides: Partial<SkillTreeNode> = {}): SkillTreeNode {
  return {
    id,
    branchId: 'foundation',
    name: id,
    summary: '',
    requires: [],
    requirements: [],
    availability: 'playable',
    ...overrides,
  };
}

function statusFor(statuses: readonly SkillNodeStatus[], id: string): SkillNodeStatus {
  const found = statusIndex(statuses).get(id);
  if (found === undefined) throw new Error(`No status for ${id}`);
  return found;
}

describe('tierAtLeast', () => {
  it('orders the tiers', () => {
    expect(tierAtLeast('gold', 'bronze')).toBe(true);
    expect(tierAtLeast('silver', 'bronze')).toBe(true);
    expect(tierAtLeast('bronze', 'silver')).toBe(false);
    expect(tierAtLeast('none', 'bronze')).toBe(false);
  });

  it('treats a tier as meeting itself', () => {
    for (const tier of ['none', 'bronze', 'silver', 'gold'] as const) {
      expect(tierAtLeast(tier, tier)).toBe(true);
    }
  });

  it('treats no tier as satisfying a no-tier minimum', () => {
    expect(tierAtLeast('none', 'none')).toBe(true);
  });
});

describe('star requirements', () => {
  it('counts cells at or above the requested tier', () => {
    const mastery = [
      entry(0, 'right', 'bronze'),
      entry(0, 'left', 'gold'),
      entry(7, 'right', 'none'),
    ];
    const progress = evaluateRequirement(starsRequirement({ tier: 'bronze', count: 2 }), mastery);

    expect(progress.have).toBe(2);
    expect(progress.met).toBe(true);
  });

  it('does not count a lower tier towards a higher one', () => {
    const mastery = [entry(0, 'right', 'bronze'), entry(0, 'left', 'bronze')];
    const progress = evaluateRequirement(starsRequirement({ tier: 'silver', count: 1 }), mastery);

    expect(progress.have).toBe(0);
    expect(progress.met).toBe(false);
  });

  it('restricts the count to one drill when asked', () => {
    const mastery = [
      entry(0, 'right', 'gold', 'scaleRunner'),
      entry(0, 'right', 'gold', 'chordQuest'),
    ];
    const scoped = evaluateRequirement(
      starsRequirement({ tier: 'bronze', count: 2, drillId: 'scaleRunner' }),
      mastery
    );
    const global = evaluateRequirement(starsRequirement({ tier: 'bronze', count: 2 }), mastery);

    expect(scoped.have).toBe(1);
    expect(global.have).toBe(2);
  });

  it('states the shortfall in the requirement text', () => {
    // A locked node with no stated requirement is just a wall.
    const progress = evaluateRequirement(
      starsRequirement({ tier: 'silver', count: 4, drillLabel: 'Scale Runner' }),
      [entry(0, 'right', 'silver')]
    );

    expect(progress.text).toContain('4 silver stars');
    expect(progress.text).toContain('Scale Runner');
    expect(progress.text).toContain('you have 1');
  });

  it('never demands fewer than one star', () => {
    const requirement = starsRequirement({ tier: 'bronze', count: 0 });
    expect(requirement.count).toBe(1);
  });

  it('is unmet on an empty grid', () => {
    const progress = evaluateRequirement(starsRequirement({ tier: 'bronze', count: 1 }), []);
    expect(progress.met).toBe(false);
    expect(progress.have).toBe(0);
  });
});

describe('key requirements', () => {
  it('accepts either hand by default', () => {
    const progress = evaluateRequirement(keysRequirement({ tier: 'bronze', tonics: [0] }), [
      entry(0, 'right', 'bronze'),
    ]);
    expect(progress.met).toBe(true);
  });

  it('demands each hand separately when hands is both', () => {
    const oneHand = evaluateRequirement(
      keysRequirement({ tier: 'bronze', tonics: [0], hands: 'both' }),
      [entry(0, 'right', 'bronze')]
    );
    const twoHands = evaluateRequirement(
      keysRequirement({ tier: 'bronze', tonics: [0], hands: 'both' }),
      [entry(0, 'right', 'bronze'), entry(0, 'left', 'bronze')]
    );

    expect(oneHand.met).toBe(false);
    expect(twoHands.met).toBe(true);
  });

  it('requires every listed key', () => {
    const progress = evaluateRequirement(keysRequirement({ tier: 'bronze', tonics: [0, 7, 5] }), [
      entry(0, 'right', 'bronze'),
      entry(7, 'right', 'bronze'),
    ]);

    expect(progress.have).toBe(2);
    expect(progress.need).toBe(3);
    expect(progress.met).toBe(false);
  });

  it('names keys with international letter names', () => {
    // Bb is B flat. The Polish H must never appear anywhere in the UI.
    const progress = evaluateRequirement(keysRequirement({ tier: 'bronze', tonics: [10, 11] }), []);

    expect(progress.text).toContain('Bb major');
    expect(progress.text).toContain('B major');
    expect(progress.text).not.toMatch(/\bH\b/);
  });

  it('spells a flat key with a flat, never a sharp', () => {
    const progress = evaluateRequirement(keysRequirement({ tier: 'bronze', tonics: [3] }), []);
    expect(progress.text).toContain('Eb major');
    expect(progress.text).not.toContain('D#');
  });

  it('lists several keys readably', () => {
    const progress = evaluateRequirement(
      keysRequirement({ tier: 'bronze', tonics: [0, 7, 5] }),
      []
    );
    expect(progress.text).toContain('C major, G major and F major');
  });

  it('mentions neither staves nor clefs', () => {
    // No staff notation in v1, in any tooltip or requirement line.
    const progress = evaluateRequirement(
      keysRequirement({ tier: 'gold', tonics: [0], hands: 'both' }),
      []
    );
    expect(progress.text).not.toMatch(/stave|staff|clef/i);
  });
});

describe('evaluateSkillTree', () => {
  it('opens a node with no requirements at all', () => {
    const statuses = evaluateSkillTree([node('root')], { mastery: [], unlockedNodeIds: [] });
    expect(statusFor(statuses, 'root').state).toBe('unlocked');
  });

  it('marks a node with unmet stars as available, not locked, when nothing precedes it', () => {
    // Available means "you could work on this now"; locked means "something else
    // must open first". Conflating them hides the real next step.
    const tree = [node('root', { requirements: [starsRequirement({ tier: 'bronze', count: 2 })] })];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });

    expect(statusFor(statuses, 'root').state).toBe('available');
    expect(statusFor(statuses, 'root').blockedBy).toEqual([]);
  });

  it('locks a node behind a closed prerequisite', () => {
    const tree = [
      node('a', { name: 'Alpha', requirements: [starsRequirement({ tier: 'gold', count: 9 })] }),
      node('b', { name: 'Beta', requires: ['a'] }),
    ];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });

    expect(statusFor(statuses, 'b').state).toBe('locked');
    expect(statusFor(statuses, 'b').blockedBy).toEqual(['Alpha']);
  });

  it('gates on mastery stars and not on XP', () => {
    // There is deliberately no XP or level input to this function at all: the
    // signature is the guarantee. This test documents that.
    const tree = [node('a', { requirements: [starsRequirement({ tier: 'silver', count: 1 })] })];

    const withoutStars = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });
    const withStars = evaluateSkillTree(tree, {
      mastery: [entry(0, 'right', 'silver')],
      unlockedNodeIds: [],
    });

    expect(statusFor(withoutStars, 'a').state).toBe('available');
    expect(statusFor(withStars, 'a').state).toBe('unlocked');
  });

  it('cascades unlocks down a chain in one pass', () => {
    const tree = [
      node('a'),
      node('b', { requires: ['a'] }),
      node('c', { requires: ['b'] }),
      node('d', { requires: ['c'] }),
    ];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });

    for (const id of ['a', 'b', 'c', 'd']) {
      expect(statusFor(statuses, id).state).toBe('unlocked');
    }
  });

  it('does not depend on the node list being topologically sorted', () => {
    // Curriculum order is a display concern and will be reshuffled.
    const tree = [node('d', { requires: ['c'] }), node('c', { requires: ['a'] }), node('a')];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });

    expect(statusFor(statuses, 'd').state).toBe('unlocked');
  });

  it('leaves a dependency cycle closed instead of looping forever', () => {
    const tree = [node('a', { requires: ['b'] }), node('b', { requires: ['a'] })];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });

    expect(statusFor(statuses, 'a').state).toBe('locked');
    expect(statusFor(statuses, 'b').state).toBe('locked');
  });

  it('keeps a persisted unlock even when its requirement is no longer met', () => {
    // Re-locking something the player was told they had opened would be the
    // most demoralising bug this module could have.
    const tree = [node('a', { requirements: [starsRequirement({ tier: 'gold', count: 12 })] })];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: ['a'] });

    expect(statusFor(statuses, 'a').state).toBe('unlocked');
  });

  it('opens a child of a persisted unlock', () => {
    const tree = [
      node('a', { requirements: [starsRequirement({ tier: 'gold', count: 12 })] }),
      node('b', { requires: ['a'] }),
    ];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: ['a'] });

    expect(statusFor(statuses, 'b').state).toBe('unlocked');
  });

  it('ignores unknown persisted ids without throwing', () => {
    const statuses = evaluateSkillTree([node('a')], {
      mastery: [],
      unlockedNodeIds: ['a', 'nodeFromAFutureBuild'],
    });
    expect(statuses).toHaveLength(1);
  });

  it('handles an empty tree', () => {
    expect(evaluateSkillTree([], { mastery: [], unlockedNodeIds: [] })).toEqual([]);
  });

  it('reports every requirement, met or not, for every node', () => {
    const tree = [
      node('a', {
        requirements: [
          starsRequirement({ tier: 'bronze', count: 1 }),
          starsRequirement({ tier: 'gold', count: 5 }),
        ],
      }),
    ];
    const status = statusFor(
      evaluateSkillTree(tree, { mastery: [entry(0, 'right', 'bronze')], unlockedNodeIds: [] }),
      'a'
    );

    expect(status.requirements).toHaveLength(2);
    expect(status.requirements[0]?.met).toBe(true);
    expect(status.requirements[1]?.met).toBe(false);
    expect(status.starsMet).toBe(false);
  });
});

describe('requirement summaries', () => {
  it('always answers "what do I need to do to open this"', () => {
    const tree = [
      node('a', { name: 'Alpha', requirements: [starsRequirement({ tier: 'gold', count: 4 })] }),
      node('b', { name: 'Beta', requires: ['a'] }),
      node('c', { name: 'Gamma' }),
    ];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });

    for (const status of statuses) {
      expect(status.requirementSummary.length).toBeGreaterThan(0);
    }
  });

  it('names the blocking node when stars are already earned', () => {
    const tree = [
      node('a', { name: 'Alpha', requirements: [starsRequirement({ tier: 'gold', count: 4 })] }),
      node('b', { name: 'Beta', requires: ['a'] }),
    ];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });

    expect(statusFor(statuses, 'b').requirementSummary).toContain('Alpha');
  });

  it('leads with the actionable star requirement rather than the prerequisite', () => {
    const tree = [
      node('a', { name: 'Alpha', requirements: [starsRequirement({ tier: 'gold', count: 4 })] }),
      node('b', {
        name: 'Beta',
        requires: ['a'],
        requirements: [starsRequirement({ tier: 'bronze', count: 2 })],
      }),
    ];
    const summary = statusFor(
      evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] }),
      'b'
    ).requirementSummary;

    expect(summary).toContain('bronze');
    expect(summary).not.toContain('Alpha');
  });

  it('says a drill that does not exist yet is coming later, not that it is a dead end', () => {
    const tree = [node('a', { availability: 'comingLater' })];
    const status = statusFor(evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] }), 'a');

    expect(status.state).toBe('unlocked');
    expect(status.startable).toBe(false);
    expect(status.requirementSummary).toMatch(/later build/i);
  });

  it('marks an open node with a real drill as startable', () => {
    const status = statusFor(
      evaluateSkillTree([node('a', { availability: 'playable' })], {
        mastery: [],
        unlockedNodeIds: [],
      }),
      'a'
    );
    expect(status.startable).toBe(true);
  });

  it('marks an available node startable, because practising it is how it opens', () => {
    // Gating the start button on being unlocked would only offer the drill once
    // the work was already done.
    const status = statusFor(
      evaluateSkillTree(
        [node('a', { requirements: [starsRequirement({ tier: 'gold', count: 4 })] })],
        { mastery: [], unlockedNodeIds: [] }
      ),
      'a'
    );

    expect(status.state).toBe('available');
    expect(status.startable).toBe(true);
  });

  it('never marks a locked node startable', () => {
    const tree = [
      node('a', { requirements: [starsRequirement({ tier: 'gold', count: 4 })] }),
      node('b', { requires: ['a'] }),
    ];
    const statuses = evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] });

    expect(statusFor(statuses, 'b').state).toBe('locked');
    expect(statusFor(statuses, 'b').startable).toBe(false);
  });

  it('never marks an unbuilt drill startable in any state', () => {
    const tree = [
      node('a', { availability: 'comingLater' }),
      node('b', {
        availability: 'comingLater',
        requirements: [starsRequirement({ tier: 'gold', count: 4 })],
      }),
    ];
    for (const status of evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] })) {
      expect(status.startable).toBe(false);
    }
  });

  it('uses coaching language, never blame', () => {
    const tree = [node('a', { requirements: [keysRequirement({ tier: 'gold', tonics: [0, 7] })] })];
    const summary = statusFor(
      evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] }),
      'a'
    ).requirementSummary.toLowerCase();

    expect(summary).not.toContain('wrong');
    expect(summary).not.toContain('fail');
    expect(summary).not.toContain('bad');
  });
});

describe('unlockedNodeIds', () => {
  it('returns the open nodes, sorted', () => {
    const tree = [node('zeta'), node('alpha'), node('mid', { requires: ['nope'] })];
    expect(unlockedNodeIds(tree, { mastery: [], unlockedNodeIds: [] })).toEqual(['alpha', 'zeta']);
  });

  it('includes persisted ids that are still in the tree', () => {
    const tree = [node('a', { requirements: [starsRequirement({ tier: 'gold', count: 9 })] })];
    expect(unlockedNodeIds(tree, { mastery: [], unlockedNodeIds: ['a'] })).toEqual(['a']);
  });
});

describe('newlyUnlockedNodeIds', () => {
  it('reports only what the profile has not recorded', () => {
    const tree = [node('a'), node('b')];
    expect(newlyUnlockedNodeIds(tree, { mastery: [], unlockedNodeIds: ['a'] })).toEqual(['b']);
  });

  it('is empty once everything open has been recorded', () => {
    const tree = [node('a'), node('b')];
    expect(newlyUnlockedNodeIds(tree, { mastery: [], unlockedNodeIds: ['a', 'b'] })).toEqual([]);
  });

  it('reports a node that a new star has just opened', () => {
    const tree = [node('a', { requirements: [starsRequirement({ tier: 'silver', count: 1 })] })];
    expect(
      newlyUnlockedNodeIds(tree, {
        mastery: [entry(0, 'right', 'silver')],
        unlockedNodeIds: [],
      })
    ).toEqual(['a']);
  });
});

describe('summariseSkillTree', () => {
  it('counts each state', () => {
    const tree = [
      node('a'),
      node('b', { requirements: [starsRequirement({ tier: 'gold', count: 9 })] }),
      node('c', { requires: ['b'] }),
    ];
    const summary = summariseSkillTree(
      evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] })
    );

    expect(summary).toMatchObject({ total: 3, unlocked: 1, available: 1, locked: 1 });
  });

  it('separates nodes that can be played from those awaiting a drill', () => {
    const tree = [node('a'), node('b', { availability: 'comingLater' })];
    const summary = summariseSkillTree(
      evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] })
    );

    expect(summary.startable).toBe(1);
    expect(summary.awaitingDrill).toBe(1);
  });

  it('does not count a locked node as awaiting a drill', () => {
    // Locked is blocked by a prerequisite, which is a different problem from a
    // drill that has not been built.
    const tree = [
      node('gate', { requirements: [starsRequirement({ tier: 'gold', count: 9 })] }),
      node('child', { requires: ['gate'] }),
    ];
    const summary = summariseSkillTree(
      evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] })
    );

    expect(summary.locked).toBe(1);
    expect(summary.awaitingDrill).toBe(0);
  });

  it('handles an empty tree', () => {
    expect(summariseSkillTree([])).toMatchObject({ total: 0, unlocked: 0, startable: 0 });
  });
});

describe('nextSteps', () => {
  it('puts available nodes ahead of locked ones', () => {
    const tree = [
      node('locked', { requires: ['gate'] }),
      node('gate', { requirements: [starsRequirement({ tier: 'gold', count: 9 })] }),
      node('available', { requirements: [starsRequirement({ tier: 'bronze', count: 1 })] }),
    ];
    const steps = nextSteps(evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] }));

    expect(steps[0]?.state).toBe('available');
  });

  it('surfaces the closest available node first', () => {
    const tree = [
      node('far', { requirements: [starsRequirement({ tier: 'bronze', count: 12 })] }),
      node('near', { requirements: [starsRequirement({ tier: 'bronze', count: 2 })] }),
    ];
    const steps = nextSteps(evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] }));

    expect(steps[0]?.nodeId).toBe('near');
  });

  it('never lists an already-open node', () => {
    const tree = [node('open'), node('shut', { requires: ['missing'] })];
    const steps = nextSteps(evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] }));

    expect(steps.map((s) => s.nodeId)).toEqual(['shut']);
  });

  it('honours the limit', () => {
    const tree = Array.from({ length: 8 }, (_, i) =>
      node(`n${i}`, { requirements: [starsRequirement({ tier: 'gold', count: 5 })] })
    );
    expect(
      nextSteps(evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] }), 2)
    ).toHaveLength(2);
  });

  it('returns nothing for a fully open tree', () => {
    const tree = [node('a'), node('b')];
    expect(nextSteps(evaluateSkillTree(tree, { mastery: [], unlockedNodeIds: [] }))).toEqual([]);
  });
});
