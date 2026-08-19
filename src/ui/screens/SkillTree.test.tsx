/**
 * @vitest-environment jsdom
 */

/**
 * Skill tree screen tests.
 *
 * The unlock arithmetic is covered in `core/progression/skillTree.test.ts`. What
 * matters here is the promises the screen itself makes: every locked node states
 * a requirement, nodes without a drill read as coming later rather than as dead
 * buttons, and the one playable path actually starts a drill.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SkillTreeScreen } from './SkillTree';
import { useProfileStore } from '../../game/profileStore';
import { createProfile, type Profile } from '../../core/profile/profile';
import { cellId, type MasteryCell, type MasteryTier } from '../../core/progression/mastery';
import { SCALE_RUNNER_ID, STARTER_KEYS, type DrillInstance } from '../../data/drills';
import { CHUNK_DRILL_ID } from '../../data/chunkDrills';
import { SKILL_TREE } from '../../data/skillTree';
import { disposeServices, getServices } from '../../game/services';

const NOW = '2026-01-15T10:00:00.000Z';

function cell(tonic: number, hand: string, tier: MasteryTier): MasteryCell {
  return {
    id: cellId(SCALE_RUNNER_ID, tonic, hand),
    tier,
    meanComposite: 88,
    attempts: 5,
    lastPracticedDay: '2026-01-14',
    bestBpm: 90,
  };
}

function setProfile(mutate: (profile: Profile) => Profile = (p) => p): void {
  useProfileStore.setState({
    profile: mutate(createProfile(NOW)),
    loaded: true,
    loadNotice: null,
    decayOnLoad: null,
  });
}

function withCells(cells: readonly MasteryCell[]): (profile: Profile) => Profile {
  return (profile) => ({
    ...profile,
    cells: Object.fromEntries(cells.map((c) => [c.id, c])),
  });
}

function renderTree(): {
  onStartDrill: ReturnType<typeof vi.fn>;
  onBack: ReturnType<typeof vi.fn>;
} {
  const onStartDrill = vi.fn();
  const onBack = vi.fn();
  render(
    <SkillTreeScreen onBack={onBack} onStartDrill={onStartDrill} onOpenMasteryGrid={vi.fn()} />
  );
  return { onStartDrill, onBack };
}

beforeEach(() => {
  setProfile();
});

afterEach(() => {
  cleanup();
  // Mocks first, then the services: a spy left on a torn-down singleton would
  // leak into the next test's fresh one.
  vi.restoreAllMocks();
  disposeServices();
  useProfileStore.setState({
    profile: createProfile(NOW),
    loaded: false,
    loadNotice: null,
    decayOnLoad: null,
  });
});

describe('SkillTree rendering', () => {
  it('renders without throwing on a brand-new profile', () => {
    expect(() => renderTree()).not.toThrow();
  });

  it('shows all six branches', () => {
    renderTree();
    for (const name of ['Foundation', 'Scales', 'Harmony', 'Blues', 'Songcraft', 'Ear']) {
      expect(screen.getByText(name)).toBeDefined();
    }
  });

  it('renders every node in the tree', () => {
    const { container } = render(
      <SkillTreeScreen onBack={vi.fn()} onStartDrill={vi.fn()} onOpenMasteryGrid={vi.fn()} />
    );
    expect(container.querySelectorAll('.tree-node')).toHaveLength(SKILL_TREE.length);
  });

  it('states that nodes gate on stars rather than XP', () => {
    renderTree();
    expect(screen.getByText(/mastery stars, not on XP/i)).toBeDefined();
  });
});

describe('SkillTree requirements are always visible', () => {
  it('gives every locked or available node a stated gate', () => {
    // A locked node with no stated requirement is just a wall.
    const { container } = render(
      <SkillTreeScreen onBack={vi.fn()} onStartDrill={vi.fn()} onOpenMasteryGrid={vi.fn()} />
    );

    const gated = container.querySelectorAll('.tree-node-locked, .tree-node-available');
    expect(gated.length).toBeGreaterThan(0);

    for (const node of gated) {
      const gate = node.querySelector('.tree-node-gate');
      expect(gate).not.toBeNull();
      expect((gate?.textContent ?? '').trim().length).toBeGreaterThan(0);
    }
  });

  it('names the missing key in a partly-finished requirement', () => {
    setProfile(withCells([cell(0, 'right', 'bronze'), cell(7, 'right', 'bronze')]));
    renderTree();

    // C and G are done; F is not, and the screen must say so.
    expect(screen.getAllByText(/F major/).length).toBeGreaterThan(0);
  });

  it('marks a met requirement as done', () => {
    setProfile(
      withCells(
        STARTER_KEYS.flatMap((t) => [cell(t, 'right', 'bronze'), cell(t, 'left', 'bronze')])
      )
    );
    const { container } = render(
      <SkillTreeScreen onBack={vi.fn()} onStartDrill={vi.fn()} onOpenMasteryGrid={vi.fn()} />
    );
    expect(container.querySelectorAll('.requirement-met').length).toBeGreaterThan(0);
  });

  it('names the blocking node when a prerequisite is closed', () => {
    renderTree();
    // Sharp keys sit behind the C, G and F node.
    expect(screen.getAllByText(/Open C, G and F first/).length).toBeGreaterThan(0);
  });
});

describe('SkillTree honesty about unbuilt drills', () => {
  it('tags nodes whose drill does not exist as coming later', () => {
    renderTree();
    expect(screen.getAllByText('Coming later').length).toBeGreaterThan(0);
  });

  it('never renders a start button for a node with no drill', () => {
    const { container } = render(
      <SkillTreeScreen onBack={vi.fn()} onStartDrill={vi.fn()} onOpenMasteryGrid={vi.fn()} />
    );

    for (const node of container.querySelectorAll('.tree-node-later')) {
      expect(node.querySelector('.tree-start')).toBeNull();
    }
  });

  it('says the later branches are on the map but not ready', () => {
    renderTree();
    expect(screen.getByText(/next, not because they/i)).toBeDefined();
  });
});

describe('SkillTree drill launching', () => {
  it('starts a drill from an open, playable node', () => {
    const { onStartDrill } = renderTree();
    const buttons = screen.getAllByText('Practise this');

    expect(buttons.length).toBeGreaterThan(0);
    buttons[0]?.click();
    expect(onStartDrill).toHaveBeenCalledTimes(1);
  });

  it('passes a fully specified instance with a Scale Runner cell id', () => {
    const { onStartDrill } = renderTree();
    screen.getAllByText('Practise this')[0]?.click();

    const instance = onStartDrill.mock.calls[0]?.[0] as { cellId: string; bpm: number } | undefined;
    expect(instance?.cellId).toContain(SCALE_RUNNER_ID);
    expect(instance?.bpm).toBeGreaterThan(0);
  });

  it('targets a key the node is actually about', () => {
    // The sharp-keys node must not send the player back to C major.
    setProfile(
      withCells([
        ...STARTER_KEYS.flatMap((t) => [cell(t, 'right', 'gold'), cell(t, 'left', 'gold')]),
      ])
    );
    const { onStartDrill } = renderTree();

    const buttons = screen.getAllByText('Practise this');
    // The last playable node in the Scales column is reached after Foundation.
    const targeted = buttons.some((button) => {
      onStartDrill.mockClear();
      button.click();
      const instance = onStartDrill.mock.calls[0]?.[0] as { tonic: number } | undefined;
      return instance !== undefined && [2, 9, 4, 11].includes(instance.tonic);
    });

    expect(targeted).toBe(true);
  });

  it('goes back', () => {
    const { onBack } = renderTree();
    screen.getByText('← Back').click();
    expect(onBack).toHaveBeenCalled();
  });
});

describe('SkillTree persistence', () => {
  it('records newly opened nodes in the profile', () => {
    setProfile(
      withCells(
        STARTER_KEYS.flatMap((t) => [cell(t, 'right', 'bronze'), cell(t, 'left', 'bronze')])
      )
    );
    renderTree();

    const stored = useProfileStore.getState().profile.unlockedNodeIds;
    expect(stored).toContain('foundation.threeKeys');
    expect(stored).toContain('foundation.bothHands');
  });

  it('keeps a persisted unlock that the current grid no longer justifies', () => {
    setProfile((profile) => ({ ...profile, unlockedNodeIds: ['scales.goldStandard'] }));
    renderTree();

    expect(useProfileStore.getState().profile.unlockedNodeIds).toContain('scales.goldStandard');
  });
});

/**
 * The rendered card for a node, by its display name.
 *
 * Throws rather than returning null: every one of these tests is meaningless if
 * the node is absent, and "no start button" must fail as a missing node rather
 * than as a silently skipped assertion.
 */
function nodeCard(name: string): HTMLElement {
  const card = [...document.querySelectorAll('.tree-node')].find((element) =>
    element.textContent.includes(name)
  );
  if (!(card instanceof HTMLElement)) throw new Error(`no "${name}" node is rendered`);
  return card;
}

/** Clicks a node's start button, failing loudly when it has none. */
function startNode(name: string): void {
  const card = nodeCard(name);
  const button = card.querySelector<HTMLButtonElement>('.tree-start');
  if (button === null) throw new Error(`the "${name}" node has no start button`);
  button.click();
}

describe('SkillTree chunk drill', () => {
  /*
   * The chunk drill was ~1900 lines of complete, tested code that nothing in
   * `src/ui` or `src/game` imported, behind a node marked `comingLater` that
   * rendered as a non-interactive tag. These tests assert it is genuinely
   * reachable — a node that starts a drill, and a drill that is actually the
   * chunk rather than the scale.
   */
  it('offers the chunk node as playable rather than coming later', () => {
    renderTree();
    const node = nodeCard('Chunk drills');
    expect(node.classList.contains('tree-node-later')).toBe(false);
    expect(node.querySelector('.tree-start')).not.toBeNull();
  });

  it('starts a chunk instance, not the parent scale', () => {
    const { onStartDrill } = renderTree();
    startNode('Chunk drills');

    expect(onStartDrill).toHaveBeenCalledTimes(1);
    const instance = onStartDrill.mock.calls[0]?.[0] as DrillInstance;
    expect(instance.drillId).toBe(CHUNK_DRILL_ID);
    // The chunk plan is what makes `useDrillSession` build a looped timeline.
    expect(instance.chunk).toBeDefined();
    expect(instance.chunk?.segment.notes.length).toBeGreaterThan(1);
  });

  it('credits the chunk to the parent scale cell', () => {
    // Chunk work is practice *for* the scale, so it must not create a cell of its
    // own. Whether it may *certify* that cell is decided by `certifiesMastery`.
    const { onStartDrill } = renderTree();
    startNode('Chunk drills');

    const instance = onStartDrill.mock.calls[0]?.[0] as DrillInstance;
    expect(instance.cellId).toContain(SCALE_RUNNER_ID);
    expect(instance.cellId).not.toContain(CHUNK_DRILL_ID);
  });

  it('pitches the chunk at or below the bottom of the ladder for a new player', () => {
    // Isolating a crossing happens *below* the tempo at which it falls apart;
    // drilling it at the breaking tempo just rehearses the break.
    const { onStartDrill } = renderTree();
    startNode('Chunk drills');

    const instance = onStartDrill.mock.calls[0]?.[0] as DrillInstance;
    expect(instance.bpm).toBe(60);
  });

  it('is reachable without first earning silver stars in six keys', () => {
    // It moved off `scales.upTempo` deliberately: gating the remedy for shaky
    // crossings behind up-to-tempo scales put it out of reach of the player it
    // helps most.
    renderTree();
    // A brand-new profile, so nothing has been earned at all.
    expect(nodeCard('Chunk drills').classList.contains('tree-node-locked')).toBe(false);
  });
});

describe('SkillTree announces an unlock', () => {
  /*
   * Plan §6 lists unlocks alongside combo escalation and the streak as part of the
   * reward layer. `Sfx.unlock` was implemented and called by nothing, so a node
   * opening was persisted in complete silence — the single most rewarding moment
   * in the tree passed without a sound.
   *
   * The delta is what makes firing from an effect safe: `newlyUnlockedNodeIds`
   * returns only nodes not already persisted, and the write that follows empties
   * it, so a node announces itself exactly once however often the screen renders.
   */
  it('sounds an unlock when a node newly opens', () => {
    const unlock = vi.spyOn(getServices().sfx, 'unlock');

    setProfile(
      withCells(
        STARTER_KEYS.flatMap((t) => [cell(t, 'right', 'bronze'), cell(t, 'left', 'bronze')])
      )
    );
    renderTree();

    expect(unlock).toHaveBeenCalled();
  });

  it('stays silent when nothing new opened', () => {
    // A fresh profile has already been credited with the nodes that are open from
    // the start on its first evaluation, so revisiting must not re-announce them.
    const unlock = vi.spyOn(getServices().sfx, 'unlock');

    setProfile((profile) => ({
      ...profile,
      unlockedNodeIds: ['foundation.geography', 'foundation.firstScale', 'scales.chunkDrills'],
    }));
    renderTree();

    expect(unlock).not.toHaveBeenCalled();
  });

  it('does not re-announce on a re-render', () => {
    const unlock = vi.spyOn(getServices().sfx, 'unlock');

    setProfile(
      withCells(
        STARTER_KEYS.flatMap((t) => [cell(t, 'right', 'bronze'), cell(t, 'left', 'bronze')])
      )
    );
    const { rerender } = render(
      <SkillTreeScreen onBack={vi.fn()} onStartDrill={vi.fn()} onOpenMasteryGrid={vi.fn()} />
    );

    const afterFirst = unlock.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);

    rerender(
      <SkillTreeScreen onBack={vi.fn()} onStartDrill={vi.fn()} onOpenMasteryGrid={vi.fn()} />
    );
    rerender(
      <SkillTreeScreen onBack={vi.fn()} onStartDrill={vi.fn()} onOpenMasteryGrid={vi.fn()} />
    );

    expect(unlock.mock.calls.length).toBe(afterFirst);
  });

  it('sounds once for a batch rather than once per node', () => {
    // Reaching bronze in the starter keys opens several nodes at once. A burst of
    // overlapping fanfares reads as a glitch, not as a bigger reward.
    const unlock = vi.spyOn(getServices().sfx, 'unlock');

    setProfile(
      withCells(
        STARTER_KEYS.flatMap((t) => [cell(t, 'right', 'bronze'), cell(t, 'left', 'bronze')])
      )
    );
    renderTree();

    const opened = useProfileStore.getState().profile.unlockedNodeIds;
    expect(opened.length).toBeGreaterThan(1);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it('respects the sound-effects setting', () => {
    /*
     * This screen has no `start()` to have set the flag — unlike the drill, which
     * applies every audio setting when an attempt begins — so it has to pass the
     * setting through itself before making a sound.
     */
    const setEnabled = vi.spyOn(getServices().sfx, 'setEnabled');

    setProfile((profile) => ({
      ...profile,
      settings: { ...profile.settings, sfxEnabled: false },
      cells: Object.fromEntries(
        STARTER_KEYS.flatMap((t) => [cell(t, 'right', 'bronze'), cell(t, 'left', 'bronze')]).map(
          (c) => [c.id, c]
        )
      ),
    }));
    renderTree();

    expect(setEnabled).toHaveBeenCalledWith(false);
  });
});

describe('SkillTree copy rules', () => {
  it('never renders staff-notation language', () => {
    renderTree();
    expect(document.body.textContent).not.toMatch(/stave|staff notation|treble clef|bass clef/i);
  });

  it('never uses the Polish H for B natural', () => {
    renderTree();
    expect(document.body.textContent).not.toMatch(/\bH\s+(major|minor)\b/);
  });

  it('never blames the player', () => {
    renderTree();
    const text = document.body.textContent.toLowerCase();
    expect(text).not.toContain('wrong');
    expect(text).not.toContain('you failed');
  });
});
