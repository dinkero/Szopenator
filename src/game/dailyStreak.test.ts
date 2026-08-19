/**
 * @vitest-environment jsdom
 */

/**
 * The Daily Challenge streak loop, end to end through the real drill session.
 *
 * This exists because the streak silently never advanced: `completeDailyChallenge`
 * was fully implemented and unit-tested, but nothing in the app ever called it —
 * `isDaily` was dropped between the home screen and the session hook, and no test
 * asserted the number actually goes up. Unit tests on the pure function could not
 * catch that, because the pure function was never wrong.
 *
 * So these tests drive the whole completion path: a real `InputBus`, a real
 * `AttemptRecorder`, the real scorer, the real profile store, and the real hook.
 * Only the audio engine is faked, because Web Audio does not exist in jsdom and
 * the drill must be playable on a machine with no piano and no speakers anyway.
 *
 * Time is controlled on both clocks the session uses: fake timers for the
 * transport's `setTimeout`s, and a stubbed `performance.now()` for the input
 * bus's attempt clock. Faking one without the other would rebase every played
 * note against a clock that never moved.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createProfile, type Profile } from '../core/profile/profile';
import { noteOff, noteOn } from '../core/scoring/events';
import type { StreakState } from '../core/progression/streak';
import { InputBus } from '../midi/InputBus';
import { AttemptRecorder } from '../midi/recorder';
import { makeInstance } from '../data/drills';
import type { Services } from './services';
import { useProfileStore } from './profileStore';
import { useDrillSession, type DrillOutcome, type DrillSession } from './useDrillSession';

const harness = vi.hoisted(() => ({ services: null as Services | null }));

vi.mock('./services', () => ({
  getServices: (): Services => {
    if (harness.services === null) throw new Error('services not installed for this test');
    return harness.services;
  },
  disposeServices: (): void => undefined,
}));

/* -------------------------------------------------------------------------- */
/* Clocks                                                                      */
/* -------------------------------------------------------------------------- */

/** Local noon, so `todayKey()`'s local-midnight arithmetic is unambiguous. */
const TODAY = new Date(2026, 2, 10, 12, 0, 0);
const TODAY_KEY = '2026-03-10';
const YESTERDAY_KEY = '2026-03-09';

/** The stubbed `performance.now()` reading, in ms. */
let clockMs = 0;

/** Advances both clocks together and lets timers and effects settle. */
async function advance(ms: number): Promise<void> {
  clockMs += ms;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/* -------------------------------------------------------------------------- */
/* Fake audio                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Enough of the audio stack for the transport to run.
 *
 * `now()` reports zero and the count-off resolves at the timeline's first note,
 * which makes the attempt anchor land exactly on the current `performance.now()`
 * — the same relationship the real metronome produces, without an AudioContext.
 */
function installServices(firstNoteMs: number): { bus: InputBus; recorder: AttemptRecorder } {
  const bus = new InputBus({ clock: () => clockMs });
  const recorder = new AttemptRecorder(bus);

  const noop = (): void => undefined;

  harness.services = {
    bus,
    recorder,
    audio: {
      start: () => Promise.resolve(),
      now: () => 0,
      setBpm: noop,
      setMasterVolume: noop,
      startTransport: noop,
      stopTransport: noop,
      pauseTransport: noop,
      isStarted: () => true,
    },
    metronome: {
      setEnabled: noop,
      scheduleCountOff: () => ({ firstNoteTime: firstNoteMs / 1000, cancel: noop }),
      scheduleBeats: noop,
      stop: noop,
    },
    sfx: {
      setEnabled: noop,
      hit: noop,
      miss: noop,
      personalBest: noop,
      levelUp: noop,
      comboTier: noop,
      comboBreak: noop,
      unlock: noop,
      confirm: noop,
    },
    music: { setEnabled: noop, init: noop, start: noop, stop: noop, setCombo: noop },
    midi: { connect: () => Promise.resolve(false) },
    keyboard: { attach: noop, detach: noop },
    sampler: { preload: noop, releaseAll: noop },
  } as unknown as Services;

  return { bus, recorder };
}

/* -------------------------------------------------------------------------- */
/* Profile                                                                     */
/* -------------------------------------------------------------------------- */

function setProfile(streak: StreakState): void {
  const profile: Profile = { ...createProfile(TODAY.toISOString()), streak };
  useProfileStore.setState({ profile, loaded: true, loadNotice: null, decayOnLoad: null });
}

function currentStreak(): StreakState {
  return useProfileStore.getState().profile.streak;
}

/* -------------------------------------------------------------------------- */
/* Playing                                                                     */
/* -------------------------------------------------------------------------- */

const INSTANCE = makeInstance({ tonic: 0, hand: 'right', bpm: 60, subdivision: 'quarter' });

/** How far past the last note the session waits before grading. */
const FINISH_TAIL_MS = 600;

interface Attempt {
  /** Notes to play, as indices into the timeline. Omitted notes are simply missed. */
  readonly play?: (noteCount: number) => number[];
  /** Constant lateness applied to every played note, in ms. */
  readonly lateBy?: number;
}

/**
 * Runs one attempt to completion and returns the outcome.
 *
 * Notes are published straight onto the bus with the attempt's own wall clock, so
 * this is the same path the virtual keyboard and the P-145 take.
 */
async function runAttempt(
  session: () => DrillSession,
  bus: InputBus,
  attempt: Attempt = {}
): Promise<DrillOutcome> {
  const line = session().timeline;
  const late = attempt.lateBy ?? 0;
  const indices = new Set(
    (attempt.play ?? ((count: number) => Array.from({ length: count }, (_, i) => i)))(
      line.notes.length
    )
  );

  await act(async () => {
    await session().start();
  });

  // The count-off, after which the session is playing.
  await advance(line.firstNoteMs);

  let elapsed = line.firstNoteMs;
  for (const note of line.notes) {
    const at = note.timeMs + late;
    await advance(Math.max(0, at - elapsed));
    elapsed = Math.max(elapsed, at);

    if (!indices.has(note.index)) continue;

    // Wrapped because the bus handler updates held notes and the live HUD; the
    // events themselves take the ordinary publish path.
    act(() => {
      bus.publish(noteOn(note.note, 0, 90), 'virtual');
      bus.publish(noteOff(note.note, 0), 'virtual');
    });
  }

  // Past the end of the timeline, which fires the completion timer.
  await advance(line.totalMs + FINISH_TAIL_MS - elapsed + 50);

  const outcome = session().outcome;
  if (outcome === null) throw new Error('the attempt did not produce an outcome');
  return outcome;
}

/* -------------------------------------------------------------------------- */
/* Setup                                                                       */
/* -------------------------------------------------------------------------- */

beforeEach(() => {
  clockMs = 0;
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
  vi.spyOn(performance, 'now').mockImplementation(() => clockMs);

  window.HTMLCanvasElement.prototype.getContext = () => null;
});

afterEach(() => {
  cleanup();
  harness.services = null;
  useProfileStore.setState({
    profile: createProfile(TODAY.toISOString()),
    loaded: false,
    loadNotice: null,
    decayOnLoad: null,
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete window.szopenator;
});

/* -------------------------------------------------------------------------- */
/* Tests                                                                       */
/* -------------------------------------------------------------------------- */

describe('completing the Daily Challenge', () => {
  it('advances the streak', async () => {
    // The regression this whole file exists for: before the fix this stayed at 0
    // forever, because `completeDailyChallenge` had no callers in the app.
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    await runAttempt(() => result.current, bus);

    expect(currentStreak().current).toBe(1);
    expect(currentStreak().lastCompletedDay).toBe(TODAY_KEY);
  });

  it('continues a streak from yesterday rather than restarting it', async () => {
    setProfile({ current: 7, longest: 9, lastCompletedDay: YESTERDAY_KEY });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    await runAttempt(() => result.current, bus);

    expect(currentStreak().current).toBe(8);
  });

  it('records the new longest streak', async () => {
    setProfile({ current: 9, longest: 9, lastCompletedDay: YESTERDAY_KEY });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    await runAttempt(() => result.current, bus);

    expect(currentStreak().longest).toBe(10);
  });

  it('reports the advance on the outcome, for the results card', async () => {
    setProfile({ current: 3, longest: 3, lastCompletedDay: YESTERDAY_KEY });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.streakAdvanced).toBe(true);
    expect(outcome.streakDays).toBe(4);
  });

  it('does not advance the streak twice on the same day', async () => {
    setProfile({ current: 4, longest: 4, lastCompletedDay: YESTERDAY_KEY });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    await runAttempt(() => result.current, bus);
    expect(currentStreak().current).toBe(5);

    // "Run it again" is practice, not a second day.
    await runAttempt(() => result.current, bus);
    expect(currentStreak().current).toBe(5);
  });

  it('leaves the streak alone for an ordinary quest', async () => {
    setProfile({ current: 6, longest: 6, lastCompletedDay: YESTERDAY_KEY });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: false }));
    const outcome = await runAttempt(() => result.current, bus);

    expect(currentStreak().current).toBe(6);
    expect(currentStreak().lastCompletedDay).toBe(YESTERDAY_KEY);
    expect(outcome.streakAdvanced).toBe(false);
  });

  it('defaults to leaving the streak alone when the caller says nothing', async () => {
    // The failure mode was a *dropped* flag, so the default must be the safe one.
    setProfile({ current: 6, longest: 6, lastCompletedDay: YESTERDAY_KEY });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE));
    await runAttempt(() => result.current, bus);

    expect(currentStreak().current).toBe(6);
  });
});

describe('the streak survives a bad day', () => {
  it('advances even when the attempt did not pass', async () => {
    // Deliberate: the streak counts days shown up for, not days performed well.
    // Gating it on a grade would let a generated daily the player cannot clear
    // end the streak permanently, and the tone rules say failure coaches.
    setProfile({ current: 12, longest: 12, lastCompletedDay: YESTERDAY_KEY });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const outcome = await runAttempt(() => result.current, bus, {
      play: () => [0, 1],
    });

    expect(outcome.result.grade).toBe('D');
    expect(currentStreak().current).toBe(13);
  });

  it('pays no clean bonus for an attempt that did not pass', async () => {
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const outcome = await runAttempt(() => result.current, bus, { play: () => [0, 1] });

    expect(outcome.xp.dailyChallengeBonus).toBe(1);
  });
});

describe('the clean first attempt bonus', () => {
  it('pays on a clean first run of the daily', async () => {
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.result.grade).toBe('S');
    expect(outcome.xp.dailyChallengeBonus).toBe(1.5);
  });

  it('multiplies the XP actually awarded, not just the breakdown', async () => {
    // The breakdown is what the results card itemises; a bonus that appeared
    // there without reaching the total would be a lie told very convincingly.
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const outcome = await runAttempt(() => result.current, bus);

    const withoutBonus = outcome.xp.total / outcome.xp.dailyChallengeBonus;
    expect(outcome.xp.total).toBeGreaterThan(withoutBonus);
    expect(useProfileStore.getState().profile.totalXp).toBe(outcome.xp.total);
  });

  it('does not pay on the same drill run as a quest', async () => {
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: false }));
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.xp.dailyChallengeBonus).toBe(1);
  });

  it('is forfeited by retrying, even when the first run never finished', async () => {
    // `retry` abandons and starts over, so without an attempt counter the bonus
    // could be farmed by rerunning until the grade landed.
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));

    await act(async () => {
      await result.current.start();
    });
    await advance(2000);
    act(() => {
      result.current.abandon();
    });

    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.result.grade).toBe('S');
    expect(outcome.xp.dailyChallengeBonus).toBe(1);
    // Abandoning cost the bonus, never the streak.
    expect(currentStreak().current).toBe(1);
  });

  it('is forfeited by attempts spent before this session existed', async () => {
    /*
     * The tempo back-off mounts a *new* session on the easier instance, which
     * restarts the in-session attempt counter at zero. Without `priorAttempts`
     * that remount would hand back first-attempt status, and because a lower rung
     * is easier, backing off would be strictly better bonus farming than plain
     * retrying — the opposite of what the counter is for.
     *
     * Asserted here rather than only through the screen because the pending check
     * independently withholds the bonus once the day is complete, which masks this
     * guard end-to-end. Both are wanted: one is about the day, this one is about
     * the attempt.
     */
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() =>
      useDrillSession(INSTANCE, { isDaily: true, priorAttempts: 1 })
    );
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.result.grade).toBe('S');
    expect(outcome.xp.dailyChallengeBonus).toBe(1);
    // The streak still advances: showing up is what it counts.
    expect(currentStreak().current).toBe(1);
  });

  it('still pays when the caller reports no prior attempts', async () => {
    // The mirror of the case above, so `priorAttempts` cannot pass by simply
    // suppressing the bonus everywhere.
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() =>
      useDrillSession(INSTANCE, { isDaily: true, priorAttempts: 0 })
    );
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.xp.dailyChallengeBonus).toBe(1.5);
  });

  it('is not paid again once the day is already complete', async () => {
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const first = await runAttempt(() => result.current, bus);
    const second = await runAttempt(() => result.current, bus);

    expect(first.xp.dailyChallengeBonus).toBe(1.5);
    expect(second.xp.dailyChallengeBonus).toBe(1);
  });

  it('withholds the bonus from a merely decent pass', async () => {
    // "Clean" is grade A or better. 90 ms of drag on every note is a real
    // attempt worth XP, but it is not the clean run the bonus is for.
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const outcome = await runAttempt(() => result.current, bus, { lateBy: 90 });

    expect(outcome.result.accuracy).toBe(100);
    expect(outcome.xp.dailyChallengeBonus).toBe(1);
    expect(outcome.xp.total).toBeGreaterThan(0);
  });
});

describe('the streak multiplier reaches the XP economy', () => {
  it('uses the streak the player brought into the attempt, not the advanced one', async () => {
    // Advancing first and then multiplying would pay today's day twice.
    setProfile({ current: 10, longest: 10, lastCompletedDay: YESTERDAY_KEY });
    const { bus } = installServices(4000);

    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.xp.streakMultiplier).toBeCloseTo(1.5, 6);
    expect(currentStreak().current).toBe(11);
  });

  it('is worth more XP at a long streak than at none', async () => {
    setProfile({ current: 0, longest: 0, lastCompletedDay: null });
    const { bus: coldBus } = installServices(4000);
    const cold = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const withoutStreak = await runAttempt(() => cold.result.current, coldBus);
    cold.unmount();

    setProfile({ current: 20, longest: 20, lastCompletedDay: YESTERDAY_KEY });
    const { bus: hotBus } = installServices(4000);
    const hot = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    const withStreak = await runAttempt(() => hot.result.current, hotBus);

    expect(withStreak.xp.total).toBeGreaterThan(withoutStreak.xp.total);
  });
});

describe('decay on load and completion together', () => {
  it('advances from the decayed value, not the stale stored one', async () => {
    // `profileStore.load` applies decay before anything is rendered, so a streak
    // that missed days must be counted from what survived — and the completion
    // must not apply decay a second time on top of it.
    const stored: Profile = {
      ...createProfile(TODAY.toISOString()),
      // Four days ago: three missed days, costing 2 + 3 + 4 = 9.
      streak: { current: 20, longest: 20, lastCompletedDay: '2026-03-06' },
    };

    Object.defineProperty(window, 'szopenator', {
      configurable: true,
      writable: true,
      value: {
        storage: {
          readProfile: () => Promise.resolve(stored),
          writeProfile: () => Promise.resolve(true),
        },
      },
    });

    await act(async () => {
      await useProfileStore.getState().load();
    });
    expect(currentStreak().current).toBe(11);

    const { bus } = installServices(4000);
    const { result } = renderHook(() => useDrillSession(INSTANCE, { isDaily: true }));
    await runAttempt(() => result.current, bus);

    expect(currentStreak().current).toBe(12);
    expect(currentStreak().lastCompletedDay).toBe(TODAY_KEY);
  });
});
