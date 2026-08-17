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
import { SCALE_RUNNER_ID, STARTER_KEYS } from '../../data/drills';
import { SKILL_TREE } from '../../data/skillTree';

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
