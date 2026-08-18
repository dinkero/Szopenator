/**
 * @vitest-environment jsdom
 */

/**
 * Profile loading, and specifically what load does to the streak.
 *
 * Decay is applied at load so the home screen shows an honest number, and the
 * reduced value is then persisted. That persistence is the subtle part:
 * `applyDecay` is idempotent only while its result is *not* stored, because it
 * recomputes the penalty from the gap to `lastCompletedDay` every time. Storing
 * the reduced streak next to an unchanged anchor day leaves the profile claiming
 * a debt that has already been paid, and `completeDailyChallenge` decays again
 * before it advances — so the same missed days would be charged twice, once on
 * open and once on the very attempt meant to rescue the streak.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProfile, type Profile } from '../core/profile/profile';
import {
  daysUntilDecay,
  isDailyChallengePending,
  type StreakState,
} from '../core/progression/streak';
import { todayKey, useProfileStore } from './profileStore';

/** Local noon, so local-midnight day keys are unambiguous. */
const TODAY = new Date(2026, 2, 10, 12, 0, 0);
const TODAY_KEY = '2026-03-10';
const YESTERDAY_KEY = '2026-03-09';

function stored(streak: StreakState): Profile {
  return { ...createProfile(TODAY.toISOString()), streak };
}

/** Installs a storage bridge serving one profile, and records what is written. */
function installStorage(profile: Profile): { writes: Profile[] } {
  const writes: Profile[] = [];

  Object.defineProperty(window, 'szopenator', {
    configurable: true,
    writable: true,
    value: {
      storage: {
        readProfile: () => Promise.resolve(profile),
        writeProfile: (next: Profile) => {
          writes.push(next);
          return Promise.resolve(true);
        },
      },
    },
  });

  return { writes };
}

async function load(): Promise<StreakState> {
  await useProfileStore.getState().load();
  return useProfileStore.getState().profile.streak;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
});

afterEach(() => {
  useProfileStore.setState({
    profile: createProfile(TODAY.toISOString()),
    loaded: false,
    loadNotice: null,
    decayOnLoad: null,
  });
  vi.useRealTimers();
  delete window.szopenator;
});

describe('todayKey', () => {
  it('uses the local calendar day, not the UTC one', () => {
    // A late-evening session must not count as tomorrow.
    vi.setSystemTime(new Date(2026, 2, 10, 23, 30, 0));
    expect(todayKey()).toBe(TODAY_KEY);
  });
});

describe('streak decay at load', () => {
  it('leaves an up-to-date streak completely alone', async () => {
    installStorage(stored({ current: 5, longest: 5, lastCompletedDay: TODAY_KEY }));
    expect(await load()).toEqual({ current: 5, longest: 5, lastCompletedDay: TODAY_KEY });
  });

  it('leaves yesterday alone: nothing has been missed yet', async () => {
    installStorage(stored({ current: 5, longest: 5, lastCompletedDay: YESTERDAY_KEY }));
    expect(await load()).toEqual({ current: 5, longest: 5, lastCompletedDay: YESTERDAY_KEY });
  });

  it('subtracts the escalating penalty for missed days', async () => {
    // Last played four days ago: three missed days, costing 2 + 3 + 4.
    installStorage(stored({ current: 20, longest: 20, lastCompletedDay: '2026-03-06' }));
    expect((await load()).current).toBe(11);
  });

  it('reports the loss once, for the home screen warning', async () => {
    installStorage(stored({ current: 20, longest: 20, lastCompletedDay: '2026-03-06' }));
    await load();

    const decay = useProfileStore.getState().decayOnLoad;
    expect(decay?.previous).toBe(20);
    expect(decay?.decayed).toBe(9);
  });

  it('never takes the streak below zero', async () => {
    installStorage(stored({ current: 2, longest: 12, lastCompletedDay: '2026-02-20' }));
    expect((await load()).current).toBe(0);
  });

  it('keeps the longest streak, which decay must never touch', async () => {
    installStorage(stored({ current: 20, longest: 31, lastCompletedDay: '2026-03-06' }));
    expect((await load()).longest).toBe(31);
  });
});

describe('decay is charged exactly once', () => {
  it('does not compound across repeated loads', async () => {
    installStorage(stored({ current: 20, longest: 20, lastCompletedDay: '2026-03-06' }));

    expect((await load()).current).toBe(11);
    expect((await load()).current).toBe(11);
    expect((await load()).current).toBe(11);
  });

  it('moves the anchor day forward so the debt is not owed twice', async () => {
    // The stored streak has already paid for those days. Leaving the anchor at
    // the real completion date would make `completeDailyChallenge` — which
    // decays before advancing — charge for them again.
    installStorage(stored({ current: 20, longest: 20, lastCompletedDay: '2026-03-06' }));
    expect((await load()).lastCompletedDay).toBe(YESTERDAY_KEY);
  });

  it('still counts the challenge as outstanding today', async () => {
    // Settling the decay must not accidentally mark the daily as done.
    installStorage(stored({ current: 20, longest: 20, lastCompletedDay: '2026-03-06' }));
    const streak = await load();

    expect(isDailyChallengePending(streak, TODAY_KEY)).toBe(true);
  });

  it('warns that today is the day to play, rather than that it is too late', async () => {
    installStorage(stored({ current: 20, longest: 20, lastCompletedDay: '2026-03-06' }));
    const streak = await load();

    // 1 means "play today and nothing further is lost" — the honest reading once
    // the loss has been taken.
    expect(daysUntilDecay(streak, TODAY_KEY)).toBe(1);
  });

  it('keeps the real completion date when nothing decayed', async () => {
    installStorage(stored({ current: 5, longest: 5, lastCompletedDay: YESTERDAY_KEY }));
    expect((await load()).lastCompletedDay).toBe(YESTERDAY_KEY);
  });

  it('leaves a profile that never completed a challenge untouched', async () => {
    installStorage(stored({ current: 0, longest: 0, lastCompletedDay: null }));
    expect(await load()).toEqual({ current: 0, longest: 0, lastCompletedDay: null });
  });
});

describe('load failures', () => {
  it('starts fresh and says so when the profile cannot be read', async () => {
    Object.defineProperty(window, 'szopenator', {
      configurable: true,
      writable: true,
      value: {
        storage: {
          readProfile: () => Promise.reject(new Error('disk on fire')),
          writeProfile: () => Promise.resolve(true),
        },
      },
    });

    // A read failure must never block the app: an unopenable app is worse than
    // a fresh one.
    await expect(useProfileStore.getState().load()).resolves.toBeUndefined();
    expect(useProfileStore.getState().loaded).toBe(true);
    expect(useProfileStore.getState().loadNotice).toMatch(/could not be read/i);
  });

  it('loads with no storage bridge at all, as under plain vite', async () => {
    await useProfileStore.getState().load();
    expect(useProfileStore.getState().loaded).toBe(true);
    expect(useProfileStore.getState().loadNotice).toBeNull();
  });
});
