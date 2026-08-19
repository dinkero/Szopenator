/**
 * @vitest-environment jsdom
 */

/**
 * Mastery grid screen tests.
 *
 * The plan's requirements for this screen are specific enough to test directly:
 * 12 keys × skills, cells filled by tier, incomplete cells glowing, and one tap
 * from a cell into the exact drill that fills it. Each of those is asserted here,
 * along with the letter-name spelling rules.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MasteryGridScreen, SKILL_COLUMNS } from './MasteryGrid';
import { useProfileStore } from '../../game/profileStore';
import { createProfile, type Profile } from '../../core/profile/profile';
import { cellId, type MasteryCell, type MasteryTier } from '../../core/progression/mastery';
import { BLUES_SCALE_ID, SCALE_RUNNER_ID, type DrillInstance } from '../../data/drills';

const BUILT_COLUMNS = SKILL_COLUMNS.filter((column) => column.built);
const UNBUILT_COLUMNS = SKILL_COLUMNS.filter((column) => !column.built);

const NOW = '2026-01-15T10:00:00.000Z';

function cell(tonic: number, hand: string, tier: MasteryTier): MasteryCell {
  return {
    id: cellId(SCALE_RUNNER_ID, tonic, hand),
    tier,
    meanComposite: 90,
    attempts: 4,
    lastPracticedDay: '2026-01-14',
    bestBpm: 100,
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

function renderGrid(): {
  onStartDrill: ReturnType<typeof vi.fn>;
  onBack: ReturnType<typeof vi.fn>;
  container: HTMLElement;
} {
  const onStartDrill = vi.fn();
  const onBack = vi.fn();
  const { container } = render(<MasteryGridScreen onBack={onBack} onStartDrill={onStartDrill} />);
  return { onStartDrill, onBack, container };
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

describe('MasteryGrid layout', () => {
  it('renders without throwing on a brand-new profile', () => {
    expect(() => renderGrid()).not.toThrow();
  });

  it('shows twelve key rows', () => {
    const { container } = renderGrid();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(12);
  });

  it('renders a cell for every key, skill and hand', () => {
    const { container } = renderGrid();
    expect(container.querySelectorAll('.mastery-cell')).toHaveLength(12 * SKILL_COLUMNS.length * 2);
  });

  it('separates the two hands', () => {
    renderGrid();
    // R and L headers, one pair per skill column.
    expect(screen.getAllByText('R')).toHaveLength(SKILL_COLUMNS.length);
    expect(screen.getAllByText('L')).toHaveLength(SKILL_COLUMNS.length);
  });

  it('lists Scale Runner as a skill column', () => {
    renderGrid();
    expect(screen.getByText('Scale Runner')).toBeDefined();
  });
});

describe('MasteryGrid key names', () => {
  it('uses international letter names', () => {
    renderGrid();
    expect(screen.getByText('Bb')).toBeDefined();
    expect(screen.getByText('B')).toBeDefined();
  });

  it('never uses the Polish H for B natural', () => {
    renderGrid();
    expect(screen.queryByText('H')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bH\s+major\b/);
  });

  it('spells flat keys with flats, never sharps', () => {
    renderGrid();
    for (const flat of ['Bb', 'Eb', 'Ab', 'Db']) {
      expect(screen.getByText(flat)).toBeDefined();
    }
    for (const sharp of ['A#', 'D#', 'G#', 'C#']) {
      expect(screen.queryByText(sharp)).toBeNull();
    }
  });

  it('keeps F# spelled as a sharp key', () => {
    // F# major is six sharps; Gb would be six flats. The theory layer picks F#.
    renderGrid();
    expect(screen.getByText('F#')).toBeDefined();
  });

  it('never renders staff-notation language', () => {
    renderGrid();
    expect(document.body.textContent).not.toMatch(/stave|staff notation|treble clef|bass clef/i);
  });
});

describe('MasteryGrid tiers', () => {
  it('paints a cell with its earned tier', () => {
    setProfile(
      withCells([cell(0, 'right', 'gold'), cell(0, 'left', 'silver'), cell(7, 'right', 'bronze')])
    );
    const { container } = renderGrid();

    expect(container.querySelectorAll('td.tier-gold')).toHaveLength(1);
    expect(container.querySelectorAll('td.tier-silver')).toHaveLength(1);
    expect(container.querySelectorAll('td.tier-bronze')).toHaveLength(1);
  });

  it('glows every incomplete cell', () => {
    // Plan §6: incomplete cells glow faintly. Counted over the built columns,
    // since only those have cells that can ever fill.
    const { container } = renderGrid();
    const builtCells = BUILT_COLUMNS.length * 12 * 2;
    expect(container.querySelectorAll('.mastery-cell-incomplete')).toHaveLength(builtCells);
  });

  it('stops glowing a gold cell', () => {
    // The glow is an invitation; there is nothing left to do at gold.
    setProfile(withCells([cell(0, 'right', 'gold')]));
    const { container } = renderGrid();

    const gold = container.querySelector('td.tier-gold');
    expect(gold?.classList.contains('mastery-cell-incomplete')).toBe(false);
  });

  it('summarises the grid totals', () => {
    setProfile(withCells([cell(0, 'right', 'gold'), cell(0, 'left', 'bronze')]));
    renderGrid();
    expect(screen.getByText(/1 gold · 0 silver · 1 bronze/)).toBeDefined();
  });

  it('explains how each tier is earned', () => {
    renderGrid();
    expect(screen.getByText(/Bronze/)).toBeDefined();
    expect(screen.getByText(/Silver/)).toBeDefined();
    expect(screen.getByText(/Gold/)).toBeDefined();
  });
});

describe('MasteryGrid one-tap start', () => {
  it('starts a drill from a cell', () => {
    const { onStartDrill } = renderGrid();
    const buttons = screen.getAllByRole('button', { name: /Start C major, right hand/ });

    buttons[0]?.click();
    expect(onStartDrill).toHaveBeenCalledTimes(1);
  });

  it('starts exactly the drill that fills the cell', () => {
    const { onStartDrill } = renderGrid();
    screen.getByRole('button', { name: /Start Eb major, left hand/ }).click();

    const instance = onStartDrill.mock.calls[0]?.[0] as
      { tonic: number; hand: string; cellId: string } | undefined;

    expect(instance?.tonic).toBe(3);
    expect(instance?.hand).toBe('left');
    expect(instance?.cellId).toBe(cellId(SCALE_RUNNER_ID, 3, 'left'));
  });

  it('suggests the bottom of the ladder for an untouched cell', () => {
    const { onStartDrill } = renderGrid();
    screen.getByRole('button', { name: /Start C major, right hand/ }).click();

    const instance = onStartDrill.mock.calls[0]?.[0] as { bpm: number } | undefined;
    expect(instance?.bpm).toBe(60);
  });

  it('pushes the tempo up for a solid cell', () => {
    setProfile(
      withCells([{ ...cell(0, 'right', 'silver'), bestBpm: 100, meanComposite: 95, attempts: 12 }])
    );
    const { onStartDrill } = renderGrid();
    screen.getByRole('button', { name: /Start C major, right hand/ }).click();

    const instance = onStartDrill.mock.calls[0]?.[0] as { bpm: number } | undefined;
    expect(instance?.bpm).toBe(110);
  });

  it('names the current tier in the cell label', () => {
    setProfile(withCells([cell(0, 'right', 'silver')]));
    renderGrid();
    expect(
      screen.getByRole('button', { name: /Start C major, right hand.*currently silver/ })
    ).toBeDefined();
  });

  it('goes back', () => {
    const { onBack } = renderGrid();
    screen.getByText('← Back').click();
    expect(onBack).toHaveBeenCalled();
  });
});

describe('MasteryGrid honesty about unbuilt drills', () => {
  /*
   * These counts used to be written against "one built column", which was true
   * while Scale Runner was the only certifying drill. The blues scale is now a
   * second one, and it earns a column for the same reason Scale Runner has one: it
   * has cells of its own that a pass can genuinely fill.
   *
   * Derived from `SKILL_COLUMNS.built` rather than restated as literals, so the
   * property under test is "unbuilt columns are inert and uncounted" rather than
   * "there are exactly five of them".
   */
  it('marks skills whose drills do not exist as coming later', () => {
    renderGrid();
    expect(screen.getAllByText('Coming later')).toHaveLength(UNBUILT_COLUMNS.length);
  });

  it('never makes an unbuilt cell clickable', () => {
    const { container } = renderGrid();
    const unbuilt = container.querySelectorAll('td.tier-unbuilt');

    expect(unbuilt.length).toBe(12 * UNBUILT_COLUMNS.length * 2);
    for (const td of unbuilt) {
      expect(td.querySelector('button')).toBeNull();
    }
  });

  it('counts only the built drills in its totals', () => {
    // Counting cells for drills that do not exist would report the player as
    // further behind than they are.
    renderGrid();
    expect(screen.getByText(new RegExp(`${BUILT_COLUMNS.length * 24} to go`))).toBeDefined();
  });
});

describe('MasteryGrid blues column', () => {
  /*
   * The blues scale is a *separate skill*, not a variation on the major scale, and
   * this column is where the player sees that. The cells are addressed
   * `bluesScale:tonic:hand` rather than `scaleRunner:tonic:hand`, which is what
   * stops a blues pass from awarding the major scale's star and — because ghost
   * replay reads the personal-best record keyed by cell — from replacing the major
   * scale's ghost with a blues run.
   */
  it('gives the blues scale a real column', () => {
    renderGrid();
    expect(screen.getByText('Blues Scale')).toBeDefined();
  });

  it('starts the blues drill from a blues cell', () => {
    const { onStartDrill } = renderGrid();
    screen.getByRole('button', { name: /Start C blues, right hand/ }).click();

    const instance = onStartDrill.mock.calls[0]?.[0] as DrillInstance | undefined;
    expect(instance?.drillId).toBe(BLUES_SCALE_ID);
    expect(instance?.scaleType).toBe('blues');
    expect(instance?.cellId).toBe(cellId(BLUES_SCALE_ID, 0, 'right'));
  });

  it('keeps blues cells separate from Scale Runner cells', () => {
    // A gold star in C major must leave the C blues cell untouched.
    setProfile(withCells([cell(0, 'right', 'gold')]));
    const { container } = renderGrid();

    expect(container.querySelectorAll('td.tier-gold')).toHaveLength(1);
  });

  it('spells the blues keys with flats', () => {
    /*
     * `spellingForKey` forces flats for blues whatever the tonic, because that is
     * how the flattened third, fifth and seventh are always named in the material.
     * So pitch class 6 is `F#` in the Scale Runner column and `Gb` in this one, and
     * both are right for their own context.
     */
    renderGrid();
    expect(screen.getByRole('button', { name: /Start Eb blues, right hand/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /Start Gb blues, left hand/ })).toBeDefined();
    expect(screen.queryByRole('button', { name: /Start D# blues/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Start F# blues/ })).toBeNull();
  });

  it('never uses the Polish H in a blues label', () => {
    renderGrid();
    expect(screen.getByRole('button', { name: /Start B blues, right hand/ })).toBeDefined();
    expect(screen.queryByRole('button', { name: /Start H blues/ })).toBeNull();
  });
});
