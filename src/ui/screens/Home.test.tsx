/**
 * @vitest-environment jsdom
 */

/**
 * Home screen: the unlocked-key rotation, and the daily's stability.
 *
 * `dailyChallenge` and `selectQuests` have both taken an `unlockedKeys` argument
 * since they were written, and both default to `STARTER_KEYS`. Home called
 * neither with it, so opening `scales.sharpKeys` or `scales.flatKeys` changed
 * nothing a player could feel — the daily and the quests stayed in C, G and F
 * forever, which is exactly the "trapped in the comfortable keys" outcome the
 * tree exists to prevent. Unit tests on the pickers could not catch it, because
 * the pickers were never wrong.
 *
 * The other half of this file guards the property the fix could plausibly break:
 * the daily is seeded by day so the whole day gets one challenge, and widening
 * the pool must not make it unstable or disturb the streak.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createProfile, type Profile } from '../../core/profile/profile';
import { keyContext, keyName } from '../../core/theory/scale';
import type { PitchClass } from '../../core/theory/pitch';
import { STARTER_KEYS } from '../../data/drills';
import { FLAT_KEYS, SHARP_KEYS } from '../../data/skillTree';
import { useProfileStore } from '../../game/profileStore';
import { Home, type HomeProps } from './Home';

/**
 * Every callback Home requires.
 *
 * Spelled out as a type rather than inferred, so adding a nav destination is a
 * compile error here instead of a runtime `undefined` handler on a button the
 * tests do not happen to click.
 */
type HomeCallbacks = { [K in keyof HomeProps]: HomeProps[K] };

/** Local noon, so `todayKey()`'s local-midnight arithmetic is unambiguous. */
const TODAY = new Date(2026, 0, 1, 12, 0, 0);
const TODAY_KEY = '2026-01-01';

function setProfile(mutate: (profile: Profile) => Profile = (p) => p): void {
  useProfileStore.setState({
    profile: mutate(createProfile(TODAY.toISOString())),
    loaded: true,
    loadNotice: null,
    decayOnLoad: null,
  });
}

function withUnlocked(...nodeIds: string[]): (profile: Profile) => Profile {
  return (profile) => ({ ...profile, unlockedNodeIds: nodeIds });
}

function renderHome(): { rerender: () => void; props: HomeCallbacks } {
  const props: HomeCallbacks = {
    onStartDrill: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenSkillTree: vi.fn(),
    onOpenMasteryGrid: vi.fn(),
    onOpenStats: vi.fn(),
    onOpenWorkshop: vi.fn(),
    onOpenBattle: vi.fn(),
  };
  const view = render(<Home {...props} />);
  return {
    props,
    rerender: () => {
      view.rerender(<Home {...props} />);
    },
  };
}

/** Key names as the cards spell them: letter names, flats not sharps where due. */
function keyNames(tonics: readonly PitchClass[]): string[] {
  return tonics.map((tonic) => `${keyName(keyContext(tonic, 'major'))} major`);
}

/** The key named on the Daily Challenge card. */
function dailyCardKey(): string {
  const title = screen.getByText('Daily Challenge').closest('.daily-card');
  const label = title?.querySelector('.card-title')?.textContent ?? '';
  const match = /^(.+? major)/.exec(label);
  if (match?.[1] === undefined) throw new Error(`no key in daily label: "${label}"`);
  return match[1];
}

/** Keys named on every card on the screen, daily and quests alike. */
function allCardKeys(): string[] {
  return [...document.querySelectorAll('.card-title')].map((node) => {
    const match = /^(.+? major)/.exec(node.textContent);
    return match?.[1] ?? '';
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
  setProfile();
});

afterEach(() => {
  cleanup();
  useProfileStore.setState({
    profile: createProfile(TODAY.toISOString()),
    loaded: false,
    loadNotice: null,
    decayOnLoad: null,
  });
  vi.useRealTimers();
});

describe('the rotation starts narrow', () => {
  it('keeps a brand-new player in the starter keys', () => {
    renderHome();
    const starters = keyNames(STARTER_KEYS);
    for (const key of allCardKeys()) {
      expect(starters).toContain(key);
    }
  });
});

describe('unlocking keys widens the rotation', () => {
  it('can give a sharp-key player a daily outside the starter keys', () => {
    // The defect this guards: with `unlockedKeys` omitted, the daily was pinned
    // to C, G and F no matter what the tree had opened.
    setProfile(withUnlocked('scales.sharpKeys'));
    renderHome();

    // 2026-01-01 with the sharp pool seeds A major, which is not a starter key.
    expect(dailyCardKey()).toBe('A major');
    expect(keyNames(STARTER_KEYS)).not.toContain(dailyCardKey());
    expect(keyNames(SHARP_KEYS)).toContain(dailyCardKey());
  });

  it('changes the daily from the same day when a branch opens', () => {
    // Asserted as a pair, on one fixed day, so this cannot pass by accident: the
    // only difference between the two renders is the unlocked node list.
    renderHome();
    const narrow = dailyCardKey();
    cleanup();

    setProfile(withUnlocked('scales.sharpKeys'));
    renderHome();

    expect(dailyCardKey()).not.toBe(narrow);
  });

  it('offers quests outside the starter keys once the full circle is open', () => {
    // A player with every key open must not be handed two C/G/F quests forever.
    // `scales.twelveKeys` opens the whole circle, so over the pair of quest cards
    // at least one key beyond the starters should surface.
    setProfile(withUnlocked('scales.twelveKeys'));
    renderHome();

    const questKeys = [...document.querySelectorAll('.quest-card .card-title')].map((node) => {
      const match = /^(.+? major)/.exec(node.textContent);
      return match?.[1] ?? '';
    });

    expect(questKeys).toHaveLength(2);
    const starters = keyNames(STARTER_KEYS);
    expect(questKeys.some((key) => !starters.includes(key))).toBe(true);
  });

  it('spells the flat keys with flats, never the Polish H', () => {
    /*
     * Widening the pool is the first time black-note keys reach the home screen,
     * so this is where a spelling regression would first be visible.
     *
     * Note that `A#` is asserted against but `F#` is not: F sharp major is the
     * standard name for that key, and it is in the flat branch only because it
     * closes the circle. The rule is that spelling follows the key context, not
     * that sharps are banned — so what is checked is the enharmonic pairs where
     * the flat name is the right one.
     */
    setProfile(withUnlocked('scales.flatKeys'));
    renderHome();

    const text = document.body.textContent;
    expect(text).not.toMatch(/\bH\s+(major|minor)\b/);
    expect(text).not.toMatch(/\b(A#|D#|G#|C#)\s+major/);

    // Every flat-named key in the branch spells itself with a flat.
    const flatNames = keyNames(FLAT_KEYS.filter((tonic) => tonic !== 6));
    expect(flatNames).toEqual(['Bb major', 'Eb major', 'Ab major', 'Db major']);

    // And one of them genuinely reached a card, so this cannot pass vacuously on
    // a screen that is still pinned to the starter keys.
    const shown = allCardKeys();
    expect(shown.some((key) => keyNames(FLAT_KEYS).includes(key))).toBe(true);
  });
});

describe('the daily stays stable', () => {
  it('does not change across re-renders on the same day', () => {
    // Seeded by day, and memoised on the key pool, so a re-render cannot reroll
    // it. A daily that changed mid-session would break the entire chess.com
    // model it copies.
    setProfile(withUnlocked('scales.sharpKeys'));
    const { rerender } = renderHome();

    const first = dailyCardKey();
    rerender();
    rerender();

    expect(dailyCardKey()).toBe(first);
  });

  it('does not change when unrelated profile state moves', () => {
    // XP and attempt counts change constantly; neither is an input to the daily.
    setProfile(withUnlocked('scales.sharpKeys'));
    const { rerender } = renderHome();
    const first = dailyCardKey();

    useProfileStore.getState().update((profile) => ({
      ...profile,
      totalXp: profile.totalXp + 500,
      totalAttempts: profile.totalAttempts + 1,
    }));
    rerender();

    expect(dailyCardKey()).toBe(first);
  });

  it('leaves a completed daily reading as done when the pool widens', () => {
    /*
     * The stability question that actually matters. `isDailyChallengePending`
     * compares `lastCompletedDay` to today and never looks at the instance, so a
     * pool that widens mid-day — which can only happen by finishing a drill and
     * opening a branch — may relabel the card's key but cannot un-complete the
     * day or disturb the streak.
     */
    setProfile((profile) => ({
      ...profile,
      streak: { current: 4, longest: 4, lastCompletedDay: TODAY_KEY },
    }));
    renderHome();
    expect(screen.getByText('done today')).toBeDefined();
    cleanup();

    setProfile((profile) => ({
      ...profile,
      unlockedNodeIds: ['scales.sharpKeys', 'scales.flatKeys'],
      streak: { current: 4, longest: 4, lastCompletedDay: TODAY_KEY },
    }));
    renderHome();

    expect(screen.getByText('done today')).toBeDefined();
    expect(screen.queryByText('streak on the line')).toBeNull();
    expect(useProfileStore.getState().profile.streak.current).toBe(4);
  });

  it('leaves a pending daily reading as pending when the pool widens', () => {
    setProfile(withUnlocked('scales.sharpKeys'));
    renderHome();
    expect(screen.getByText('streak on the line')).toBeDefined();
    expect(screen.queryByText('done today')).toBeNull();
  });
});
