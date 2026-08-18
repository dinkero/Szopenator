/**
 * Profile persistence and the global app store.
 *
 * The pure schema, migration and repair logic lives in `core/profile`. This
 * module is the impure half: it talks to the preload storage bridge, holds the
 * live profile in a Zustand store, and debounces writes.
 *
 * Writes are debounced but always flushed after a completed attempt. Losing the
 * XP from a drill the player just finished is the single most annoying possible
 * data loss, so that particular write is never left waiting on a timer.
 */

import { create } from 'zustand';
import {
  coerceProfile,
  createProfile,
  migrateProfile,
  type Profile,
  type ProfileSettings,
} from '../core/profile/profile';
import {
  applyDecay,
  daysBetween,
  toDayKey,
  type DayKey,
  type StreakState,
  type StreakUpdate,
} from '../core/progression/streak';
import type { MasteryCell } from '../core/progression/mastery';

/** Today's day key in the player's local timezone. */
export function todayKey(): string {
  const now = new Date();
  // Local midnight, not UTC: "today" must mean the player's today, or a late
  // evening practice session could count as tomorrow.
  return toDayKey(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

export interface ProfileState {
  readonly profile: Profile;
  readonly loaded: boolean;
  /** Set when the stored profile could not be used, so the UI can say so. */
  readonly loadNotice: string | null;
  /** Streak decay applied on load, for the home screen's explicit warning. */
  readonly decayOnLoad: StreakUpdate | null;

  load: () => Promise<void>;
  save: () => Promise<void>;
  update: (mutate: (profile: Profile) => Profile) => void;
  updateSettings: (patch: Partial<ProfileSettings>) => void;
  upsertCell: (cell: MasteryCell) => void;
  replaceProfile: (profile: Profile) => Promise<void>;
  dismissNotice: () => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Milliseconds to coalesce rapid setting changes into one write. */
const SAVE_DEBOUNCE_MS = 400;

export const useProfileStore = create<ProfileState>((set, get) => ({
  profile: createProfile(nowIso()),
  loaded: false,
  loadNotice: null,
  decayOnLoad: null,

  /**
   * Loads the profile and applies streak decay.
   *
   * Decay is applied at load rather than lazily at display time so the number
   * the player sees is honest the moment the home screen appears, and so the
   * "21 → 19" message can be shown once rather than on every render.
   */
  load: async () => {
    const storage = window.szopenator?.storage;
    const now = nowIso();

    let raw: unknown = null;
    let readFailed = false;

    if (storage !== undefined) {
      try {
        raw = await storage.readProfile();
      } catch (error) {
        // A read failure must not block the app; starting fresh in memory is
        // recoverable, an unopenable app is not.
        console.warn('Could not read the stored profile:', error);
        readFailed = true;
      }
    }

    const result = migrateProfile(raw, now);
    const today = todayKey();
    const decay = applyDecay(result.profile.streak, today);

    const profile: Profile = { ...result.profile, streak: settleDecay(decay.state, today) };

    set({
      profile,
      loaded: true,
      decayOnLoad: decay.decayed > 0 ? decay : null,
      loadNotice: noticeFor(result.reset, readFailed),
    });

    // A migration or repair only becomes durable once it is written back.
    if (result.applied.length > 0 || result.reset === 'corrupt') {
      await get().save();
    }
  },

  save: async () => {
    const storage = window.szopenator?.storage;
    if (storage === undefined) return;

    const profile = { ...get().profile, updatedAt: nowIso() };
    set({ profile });

    try {
      await storage.writeProfile(profile);
    } catch (error) {
      console.warn('Could not save the profile:', error);
    }
  },

  /** Applies a change and schedules a debounced write. */
  update: (mutate) => {
    set((state) => ({ profile: mutate(state.profile) }));
    scheduleSave(get);
  },

  updateSettings: (patch) => {
    set((state) => ({
      profile: { ...state.profile, settings: { ...state.profile.settings, ...patch } },
    }));
    scheduleSave(get);
  },

  upsertCell: (cell) => {
    set((state) => ({
      profile: { ...state.profile, cells: { ...state.profile.cells, [cell.id]: cell } },
    }));
    scheduleSave(get);
  },

  /** Replaces the whole profile, for import. Written immediately. */
  replaceProfile: async (profile) => {
    set({ profile: coerceProfile(profile, nowIso()), loadNotice: null });
    await get().save();
  },

  dismissNotice: () => {
    set({ loadNotice: null });
  },
}));

/**
 * Marks decay as already charged, by moving the anchor day forward.
 *
 * Decay is computed from the gap between `lastCompletedDay` and today, which
 * makes `applyDecay` idempotent *only while the reduced streak is not persisted*.
 * The store does persist it — that is the point of applying decay at load — so
 * the stored profile would otherwise carry a streak that has already paid for
 * those missed days next to a `lastCompletedDay` that still implies they are
 * owed. `completeDailyChallenge` decays again before advancing, so the player
 * would be charged twice for the same absence: a 20-day streak four days idle
 * would read 11 on the home screen and then drop to 3 the moment they finished
 * the challenge that was supposed to save it.
 *
 * Moving the anchor to yesterday says exactly what is now true: the loss has been
 * taken, and today is still there to be claimed. `daysUntilDecay` reads 1 rather
 * than 0, which is the honest warning — play today and nothing further is lost.
 *
 * Only applied when decay actually happened, so an untouched streak keeps its
 * real completion date.
 */
function settleDecay(state: StreakState, today: DayKey): StreakState {
  if (state.lastCompletedDay === null) return state;
  if (daysBetween(state.lastCompletedDay, today) <= 1) return state;
  return { ...state, lastCompletedDay: previousDay(today) };
}

/** The day before a day key. */
function previousDay(day: DayKey): DayKey {
  const [year = '1970', month = '01', date = '01'] = day.split('-');
  return toDayKey(Date.UTC(Number(year), Number(month) - 1, Number(date)) - 86_400_000);
}

function scheduleSave(get: () => ProfileState): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void get().save();
  }, SAVE_DEBOUNCE_MS);
}

/**
 * Flushes any pending write immediately.
 *
 * Called after a completed attempt: XP the player just earned must never sit in
 * a debounce timer while they close the app.
 */
export async function flushProfileSave(): Promise<void> {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  await useProfileStore.getState().save();
}

/** Honest, non-alarming explanation of a load problem. */
function noticeFor(reset: ReturnType<typeof migrateProfile>['reset'], readFailed: boolean): string | null {
  if (readFailed) return 'Your saved profile could not be read. This session starts fresh.';

  switch (reset) {
    case 'futureVersion':
      return 'That profile was written by a newer version of Szopenator. Update to load it — your file is untouched.';
    case 'corrupt':
      return 'Your saved profile could not be read, so this one starts fresh.';
    case 'missing':
    case null:
      return null;
  }
}
