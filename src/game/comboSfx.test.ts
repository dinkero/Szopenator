/**
 * @vitest-environment jsdom
 */

/**
 * Combo escalation and the loss signal, through the real drill session.
 *
 * `Sfx.comboTier` and `Sfx.comboBreak` were implemented, tuned and unreferenced:
 * plan §6 specifies tiers at 10/25/50/100 and a filtered downsweep when the combo
 * breaks, but `useDrillSession` drove `music.setCombo` and the CSS glow while
 * never firing either sound. The unit tests could not catch that, because neither
 * function was wrong — they simply had no caller.
 *
 * Three properties are asserted, and the second is the one that needed care:
 *
 *  1. The escalation fires when a tier is crossed.
 *  2. It fires on tier *change* only — never once per hit inside a tier, and never
 *     from a re-render. A sixteenth-note run at 120 bpm crosses ten combo values a
 *     second; a sweep on each would drown the per-note hits entirely.
 *  3. Breaking the combo fires the loss signal rather than the escalation, and
 *     finishing or abandoning a run fires neither.
 *
 * Thresholds are never restated here. They come from `audio/stems`, which owns
 * them and is tested, so the sound and the stem that arrives with it cannot drift
 * apart.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createProfile } from '../core/profile/profile';
import { noteOff, noteOn } from '../core/scoring/events';
import { STEM_TIERS, tierForCombo } from '../audio/stems';
import { InputBus } from '../midi/InputBus';
import { AttemptRecorder } from '../midi/recorder';
import { makeInstance, type DrillInstance } from '../data/drills';
import type { Services } from './services';
import { useProfileStore } from './profileStore';
import { useDrillSession, type DrillSession } from './useDrillSession';

const harness = vi.hoisted(() => ({ services: null as Services | null }));

vi.mock('./services', () => ({
  getServices: (): Services => {
    if (harness.services === null) throw new Error('services not installed for this test');
    return harness.services;
  },
  disposeServices: (): void => undefined,
}));

const TODAY = new Date(2026, 2, 10, 12, 0, 0);

let clockMs = 0;

async function advance(ms: number): Promise<void> {
  clockMs += ms;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

interface SfxLog {
  readonly tiers: number[];
  readonly breaks: number[];
  readonly combos: number[];
}

/**
 * Enough of the audio stack to run the transport, with the SFX calls recorded.
 *
 * Only the audio engine is faked: jsdom has no Web Audio, and the drill has to be
 * playable on a machine with no piano and no speakers regardless.
 */
function installServices(): { bus: InputBus; log: SfxLog } {
  const bus = new InputBus({ clock: () => clockMs });
  const noop = (): void => undefined;

  const log: SfxLog = { tiers: [], breaks: [], combos: [] };

  harness.services = {
    bus,
    recorder: new AttemptRecorder(bus),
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
      scheduleCountOff: ({ beats, bpm }: { beats: number; bpm: number }) => ({
        firstNoteTime: (beats * (60_000 / bpm)) / 1000,
        cancel: noop,
      }),
      scheduleBeats: noop,
      stop: noop,
    },
    sfx: {
      setEnabled: noop,
      hit: noop,
      miss: noop,
      personalBest: noop,
      levelUp: noop,
      comboTier: (tier: number) => log.tiers.push(tier),
      comboBreak: () => log.breaks.push(1),
      unlock: noop,
      confirm: noop,
    },
    music: {
      setEnabled: noop,
      init: noop,
      start: noop,
      stop: noop,
      setCombo: (combo: number) => log.combos.push(combo),
    },
    midi: { connect: () => Promise.resolve(false), subscribe: () => noop },
    keyboard: { attach: noop, detach: noop },
    sampler: { preload: noop, releaseAll: noop },
  } as unknown as Services;

  return { bus, log };
}

/**
 * A long enough run to cross the first two tiers.
 *
 * Three octaves of sixteenth notes is 43 notes up and back down, which passes the
 * 10 and 25 thresholds and stops short of 50 — so a test can assert both that
 * tiers fire and that the ones beyond the run's reach do not.
 */
const LONG: DrillInstance = makeInstance({
  tonic: 0,
  hand: 'right',
  bpm: 60,
  subdivision: 'sixteenth',
  octaves: 3,
});

const FINISH_TAIL_MS = 600;

/** Plays an attempt, striking the timeline indices `play` selects. */
async function runAttempt(
  session: () => DrillSession,
  bus: InputBus,
  play: (noteCount: number) => number[] = (count) => Array.from({ length: count }, (_, i) => i)
): Promise<void> {
  const line = session().timeline;
  const indices = new Set(play(line.notes.length));

  await act(async () => {
    await session().start();
  });

  await advance(line.firstNoteMs);
  let elapsed = line.firstNoteMs;

  for (const note of line.notes) {
    await advance(Math.max(0, note.timeMs - elapsed));
    elapsed = Math.max(elapsed, note.timeMs);
    if (!indices.has(note.index)) continue;

    act(() => {
      bus.publish(noteOn(note.note, 0, 90), 'virtual');
      bus.publish(noteOff(note.note, 0), 'virtual');
    });
  }

  await advance(line.totalMs + FINISH_TAIL_MS + 100 - elapsed);
}

beforeEach(() => {
  clockMs = 0;
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
  vi.spyOn(performance, 'now').mockImplementation(() => clockMs);
  window.HTMLCanvasElement.prototype.getContext = () => null;
  useProfileStore.setState({
    profile: createProfile(TODAY.toISOString()),
    loaded: true,
    loadNotice: null,
    decayOnLoad: null,
  });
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
});

describe('combo escalation fires at the tier boundaries', () => {
  it('announces each tier the run reaches', async () => {
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    await runAttempt(() => result.current, bus);

    // 43 notes clean crosses 10 and 25, and stops short of 50.
    expect(log.tiers).toEqual([1, 2]);
    expect(log.breaks).toEqual([]);
  });

  it('fires the first tier exactly at the threshold the stems use', async () => {
    /*
     * Read from `STEM_TIERS` rather than written as `10`. The sound and the stem
     * are the same event — the plan's escalation is that a tier *adds a stem* —
     * so a literal here would let one move without the other.
     */
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    const firstThreshold = STEM_TIERS[0]?.minCombo ?? 10;

    await runAttempt(() => result.current, bus, (count) =>
      Array.from({ length: Math.min(count, firstThreshold) }, (_, i) => i)
    );

    expect(log.tiers).toEqual([1]);
    expect(tierForCombo(firstThreshold)).toBe(1);
  });

  it('does not announce a tier the run never reached', async () => {
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    // Nine notes: one short of the first threshold.
    await runAttempt(() => result.current, bus, () => [0, 1, 2, 3, 4, 5, 6, 7, 8]);

    expect(log.tiers).toEqual([]);
  });

  it('fires once per tier, not once per hit inside it', async () => {
    /*
     * The defect this exists to prevent. `music.setCombo` is called on every
     * single hit, so a naive wiring would have fired the sweep on every one of
     * them — a sixteenth-note run at 120 bpm produces a note every 125 ms, and a
     * 350 ms noise sweep per note would be a continuous wash that buries the
     * per-note hits the player is actually listening to.
     */
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    await runAttempt(() => result.current, bus);

    expect(log.combos.length).toBeGreaterThan(log.tiers.length * 4);
    expect(new Set(log.tiers).size).toBe(log.tiers.length);
  });

  it('does not re-announce a tier when the hook merely re-renders', async () => {
    // The tier lives in a ref, compared inside the input handler, so a repaint of
    // the HUD cannot replay the sound.
    const { bus, log } = installServices();
    const { result, rerender } = renderHook(() => useDrillSession(LONG));

    await runAttempt(() => result.current, bus);
    const afterRun = [...log.tiers];

    rerender();
    rerender();

    expect(log.tiers).toEqual(afterRun);
  });
});

describe('breaking the combo fires the loss signal', () => {
  it('sounds the break when a miss drops a tier', async () => {
    /*
     * Plan §6: breaking the combo cuts the added stems with a filtered downsweep.
     * The break is keyed off the *tier*, not the raw combo, so it fires exactly
     * when a stem is actually lost — which is what makes it an honest signal
     * rather than a punishment for any mistake.
     */
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    // Build past the first threshold, skip one note, then carry on.
    await runAttempt(() => result.current, bus, (count) =>
      Array.from({ length: count }, (_, i) => i).filter((i) => i !== 14)
    );

    expect(log.tiers[0]).toBe(1);
    expect(log.breaks.length).toBeGreaterThan(0);
  });

  it('stays silent when a miss costs no tier', async () => {
    // A miss at combo 4 loses nothing audible, and a loss signal there would be
    // punishment rather than feedback. Failure states coach; they never shame.
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    await runAttempt(() => result.current, bus, () => [0, 1, 3, 4]);

    expect(log.breaks).toEqual([]);
    expect(log.tiers).toEqual([]);
  });

  it('re-announces the tier after it is climbed back to', async () => {
    // The escalation is not one-shot per attempt: recovering a lost tier is the
    // reward for pulling the run back together, and it should be heard.
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    await runAttempt(() => result.current, bus, (count) =>
      Array.from({ length: count }, (_, i) => i).filter((i) => i !== 12)
    );

    expect(log.tiers.filter((t) => t === 1).length).toBeGreaterThan(1);
  });
});

describe('starting and finishing are not combo events', () => {
  it('fires no loss signal when the run simply ends', async () => {
    /*
     * Finishing resets the tier bookkeeping, and it must do so silently. A
     * downsweep over the results card would tell a player who just played a clean
     * run that they had dropped something.
     */
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    await runAttempt(() => result.current, bus);

    expect(log.breaks).toEqual([]);
    expect(result.current.outcome).not.toBeNull();
  });

  it('fires no loss signal when the player abandons', async () => {
    // Leaving is a decision, not a dropped combo.
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    await act(async () => {
      await result.current.start();
    });
    await advance(result.current.timeline.firstNoteMs + 4000);

    act(() => {
      bus.publish(noteOn(60, 0, 90), 'virtual');
    });

    act(() => {
      result.current.abandon();
    });

    expect(log.breaks).toEqual([]);
  });

  it('starts the next run back at tier zero', async () => {
    // Otherwise the second attempt of a session would be silent through the
    // thresholds the first one already crossed.
    const { bus, log } = installServices();
    const { result } = renderHook(() => useDrillSession(LONG));

    await runAttempt(() => result.current, bus);
    const first = log.tiers.length;
    expect(first).toBeGreaterThan(0);

    await runAttempt(() => result.current, bus);

    expect(log.tiers.length).toBe(first * 2);
  });
});

describe('the sound effects respect the settings', () => {
  it('hands the sfx enabled flag to the effects engine on start', async () => {
    /*
     * The gate lives inside `Sfx.ready()`, which checks both `enabled` and
     * `AudioEngine.isStarted()`, so the call sites do not re-check it. What has to
     * be true is that the *setting* reaches it, which `start` does — asserted here
     * rather than assumed, because the combo sounds are the loudest thing in the
     * game and a player who turned effects off must not hear them.
     */
    const enabledCalls: boolean[] = [];
    const { bus, log } = installServices();
    const services = harness.services;
    if (services === null) throw new Error('services not installed');
    (services.sfx as unknown as { setEnabled: (v: boolean) => void }).setEnabled = (v) => {
      enabledCalls.push(v);
    };

    useProfileStore.setState({
      profile: {
        ...createProfile(TODAY.toISOString()),
        settings: { ...createProfile(TODAY.toISOString()).settings, sfxEnabled: false },
      },
      loaded: true,
      loadNotice: null,
      decayOnLoad: null,
    });

    const { result } = renderHook(() => useDrillSession(LONG));
    await runAttempt(() => result.current, bus);

    expect(enabledCalls).toContain(false);
    // The session still calls through; `Sfx` itself is what stays silent, which
    // keeps the gate in exactly one place.
    expect(log.tiers.length).toBeGreaterThan(0);
  });
});
