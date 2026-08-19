/**
 * @vitest-environment jsdom
 */

/**
 * The tempo back-off offer, on the screen that has to render it.
 *
 * `suggestTempoBackOff` is covered exhaustively in `data/drills.test.ts`, and the
 * card's both-props gate in `components/ResultsCard.test.tsx`. Neither could
 * catch the actual defect: `ScaleRunner` rendered `<ResultsCard>` without either
 * prop, so the offer was unreachable no matter how weak the attempt. That is the
 * same failure mode as the dropped `isDaily` flag — correct pure logic with no
 * caller — so it is tested the same way: by driving a whole real attempt through
 * the real session and then looking at the screen.
 *
 * Both clocks the session uses are controlled: fake timers for the transport's
 * `setTimeout`s, and a stubbed `performance.now()` for the input bus's attempt
 * clock. Faking one without the other would rebase every played note against a
 * clock that never moved.
 */

import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { buildTimeline, scaleExercise, type NoteTimeline } from '../../core/exercise/timeline';
import { createProfile } from '../../core/profile/profile';
import { noteOff, noteOn } from '../../core/scoring/events';
import { InputBus } from '../../midi/InputBus';
import { AttemptRecorder } from '../../midi/recorder';
import { makeInstance, type DrillInstance } from '../../data/drills';
import type { Services } from '../../game/services';
import { useProfileStore } from '../../game/profileStore';
import { ScaleRunner } from './ScaleRunner';

const harness = vi.hoisted(() => ({ services: null as Services | null }));

vi.mock('../../game/services', () => ({
  getServices: (): Services => {
    if (harness.services === null) throw new Error('services not installed for this test');
    return harness.services;
  },
  disposeServices: (): void => undefined,
}));

/** Local noon, so `todayKey()`'s local-midnight arithmetic is unambiguous. */
const TODAY = new Date(2026, 2, 10, 12, 0, 0);

/** The stubbed `performance.now()` reading, in ms. */
let clockMs = 0;

async function advance(ms: number): Promise<void> {
  clockMs += ms;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/**
 * Enough of the audio stack for the transport to run without Web Audio.
 *
 * `now()` reports zero and the count-off resolves at the timeline's first note,
 * which puts the attempt anchor exactly on the current `performance.now()` — the
 * same relationship the real metronome produces.
 */
function installServices(): InputBus {
  const bus = new InputBus({ clock: () => clockMs });
  const noop = (): void => undefined;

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
      // Derived from the bpm the session just set, so the anchor stays correct
      // after a back-off changes the tempo underneath it.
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
      comboTier: noop,
      comboBreak: noop,
      unlock: noop,
      confirm: noop,
    },
    music: { setEnabled: noop, init: noop, start: noop, stop: noop, setCombo: noop },
    midi: { connect: () => Promise.resolve(false), subscribe: () => noop, selectInput: noop },
    keyboard: { attach: noop, detach: noop, pressNote: noop, releaseNoteFromMouse: noop },
    sampler: { preload: noop, releaseAll: noop, subscribe: () => noop, isLoaded: () => false },
  } as unknown as Services;

  return bus;
}

/** 90 bpm quarter notes: one rung above the 80 bpm the offer should suggest. */
const INSTANCE = makeInstance({ tonic: 0, hand: 'right', bpm: 90, subdivision: 'quarter' });

/** How far past the last note the session waits before grading. */
const FINISH_TAIL_MS = 600;

/**
 * A screen owner, standing in for `App`'s screen state.
 *
 * The instance is state here and the key is derived from the rung, exactly as in
 * `App`, because that ownership *is* the thing under test: a local override
 * inside `ScaleRunner` would pass a shallower test and still leave the owner
 * believing the player was at the old tempo.
 */
function Harness({
  initial,
  isDaily = false,
  onSwap,
}: {
  initial: DrillInstance;
  isDaily?: boolean;
  onSwap?: (instance: DrillInstance, attempts: number) => void;
}): React.JSX.Element {
  const [screen, setScreen] = useState<{
    instance: DrillInstance;
    continuedFrom: { attempts: number } | null;
  }>({ instance: initial, continuedFrom: null });

  return (
    <ScaleRunner
      key={`${screen.instance.cellId}-${screen.instance.subdivision}-${screen.instance.bpm}`}
      instance={screen.instance}
      isDaily={isDaily}
      priorAttempts={screen.continuedFrom?.attempts ?? 0}
      autoStart={screen.continuedFrom !== null}
      onChangeInstance={(instance, attempts) => {
        onSwap?.(instance, attempts);
        setScreen({ instance, continuedFrom: { attempts } });
      }}
      onExit={vi.fn()}
    />
  );
}

/**
 * Clicks a button and lets the resulting effects and promises settle.
 *
 * `session.start()` awaits the audio engine before it schedules anything, so a
 * bare synchronous click would return before the transport existed.
 */
async function click(text: string | RegExp): Promise<void> {
  await act(async () => {
    screen.getByText(text).click();
    await Promise.resolve();
  });
}

/**
 * The timeline the session will build for an instance.
 *
 * Rebuilt from the same pure functions `useDrillSession` uses rather than
 * hand-computed: the note count of an up-and-down scale and the count-off length
 * are both details this test has no business restating, and getting either wrong
 * would silently play against the wrong beats.
 */
function timelineFor(instance: DrillInstance): NoteTimeline {
  return buildTimeline(
    scaleExercise({
      startNote: 60 + instance.tonic,
      hand: instance.hand,
      bpm: instance.bpm,
      subdivision: instance.subdivision,
      octaves: instance.octaves,
      direction: 'upDown',
      countOffBeats: 4,
    })
  );
}

/**
 * Plays one attempt through to the results card.
 *
 * Notes go straight onto the bus with the attempt's own clock, which is the same
 * path the virtual keyboard and the P-145 take. `play` picks which timeline
 * indices are struck; omitted notes are simply missed, which is how a weak pass
 * is produced without inventing a fake `DrillResult`.
 */
async function playAttempt(
  bus: InputBus,
  instance: DrillInstance,
  play: (noteCount: number) => number[]
): Promise<void> {
  const line = timelineFor(instance);
  const indices = new Set(play(line.notes.length));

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

/** A weak pass: two notes out of the whole run, which grades D. */
const WEAK = (): number[] => [0, 1];

/** A clean pass: every note, on the beat. */
const CLEAN = (count: number): number[] => Array.from({ length: count }, (_, i) => i);

beforeEach(() => {
  clockMs = 0;
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
  vi.spyOn(performance, 'now').mockImplementation(() => clockMs);

  window.HTMLCanvasElement.prototype.getContext = () => null;
  window.ResizeObserver = class {
    observe(): void {
      /* no layout in jsdom */
    }
    unobserve(): void {
      /* no layout in jsdom */
    }
    disconnect(): void {
      /* no layout in jsdom */
    }
  };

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

describe('ScaleRunner renders the tempo back-off offer', () => {
  it('offers the easier rung after a pass below C', async () => {
    // The defect this guards: the card was rendered with neither `backOff` nor
    // `onBackOff`, so the offer could never appear however badly the pass went.
    const bus = installServices();
    render(<Harness initial={INSTANCE} />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    expect(screen.getByLabelText(/tempo back-off/i)).toBeDefined();
    expect(screen.getByText(/back up to 80 bpm/i)).toBeDefined();
    expect(screen.getByText(/drop to 80 bpm/i)).toBeDefined();
  });

  it('renders no offer after a clean pass', async () => {
    const bus = installServices();
    render(<Harness initial={INSTANCE} />);

    await click('Start');
    await playAttempt(bus, INSTANCE, CLEAN);

    expect(screen.queryByLabelText(/tempo back-off/i)).toBeNull();
  });

  it('hands the easier instance up to the owner, not a local copy', async () => {
    const onSwap = vi.fn();
    const bus = installServices();
    render(<Harness initial={INSTANCE} onSwap={onSwap} />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    await click(/drop to 80 bpm/i);

    expect(onSwap).toHaveBeenCalledTimes(1);
    const swapped = onSwap.mock.calls[0]?.[0] as DrillInstance;
    expect(swapped.bpm).toBe(80);
    expect(swapped.subdivision).toBe('quarter');
    expect(swapped.tonic).toBe(INSTANCE.tonic);
    expect(swapped.hand).toBe(INSTANCE.hand);
  });
});

describe('taking the offer restarts at the lower rung', () => {
  it('re-mounts the drill on the easier instance', async () => {
    const bus = installServices();
    render(<Harness initial={INSTANCE} />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    await click(/drop to 80 bpm/i);

    // The header is read from the instance prop, so it is the honest proof that
    // the *owner's* instance changed rather than something inside the screen.
    expect(screen.getByText(/quarter notes · 80 bpm/)).toBeDefined();
    // The results card of the previous rung is gone with the old session.
    expect(screen.queryByLabelText(/tempo back-off/i)).toBeNull();
  });

  it('starts the easier run without a second click', async () => {
    // Taking the offer is already the decision to run it again, slower. Landing
    // on a fresh Ready prompt would make one choice cost two clicks.
    const bus = installServices();
    const { container } = render(<Harness initial={INSTANCE} />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    await click(/drop to 80 bpm/i);

    // No idle overlay: the session is already counting off rather than waiting.
    expect(screen.queryByText('Ready?')).toBeNull();
    expect(screen.queryByText('Start')).toBeNull();

    // And it really reaches the playing phase, which only the transport can do.
    const easier = makeInstance({ tonic: 0, hand: 'right', bpm: 80, subdivision: 'quarter' });
    await advance(timelineFor(easier).firstNoteMs);
    expect(container.querySelector('.results-card')).toBeNull();
    expect(screen.getByText('Pause')).toBeDefined();
  });

  it('scores the easier run against the easier timeline', async () => {
    // The session is keyed to the instance, so a stale timeline would grade a
    // 90 bpm run's note times against 80 bpm notes and mark everything early.
    const bus = installServices();
    const { container } = render(<Harness initial={INSTANCE} />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    await click(/drop to 80 bpm/i);

    const easier = makeInstance({ tonic: 0, hand: 'right', bpm: 80, subdivision: 'quarter' });
    await playAttempt(bus, easier, CLEAN);

    // A clean pass at the easier tempo, which cannot happen against a timeline
    // still built for 90 bpm. Read from the grade element rather than by text,
    // since a bare "S" also occurs in ordinary copy on the card.
    expect(container.querySelector('.results-grade')?.textContent).toBe('S');
    expect(screen.queryByLabelText(/tempo back-off/i)).toBeNull();
  });
});

describe('the Daily Challenge across a back-off', () => {
  it('still advances the streak', async () => {
    // Backing off is the response the curriculum prescribes. The streak counts
    // days shown up for, so following that advice must never cost it.
    const bus = installServices();
    render(<Harness initial={INSTANCE} isDaily />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    expect(useProfileStore.getState().profile.streak.current).toBe(1);

    await click(/drop to 80 bpm/i);

    const easier = makeInstance({ tonic: 0, hand: 'right', bpm: 80, subdivision: 'quarter' });
    await playAttempt(bus, easier, CLEAN);

    // Still one: the streak counts days, not attempts, and the backed-off run
    // is the same day's daily.
    expect(useProfileStore.getState().profile.streak.current).toBe(1);
    expect(useProfileStore.getState().profile.streak.lastCompletedDay).toBe('2026-03-10');
  });

  it('keeps the drill marked as the daily on the easier rung', async () => {
    const bus = installServices();
    render(<Harness initial={INSTANCE} isDaily />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    await click(/drop to 80 bpm/i);

    expect(screen.getByText(/Daily Challenge · builds your streak/)).toBeDefined();
  });

  it('does not restore the clean-first-attempt bonus', async () => {
    // The anti-farming intent behind `attemptCountRef`: dropping a rung makes the
    // drill easier, so a bonus that reset on back-off would be strictly better
    // farming than plain retrying.
    const bus = installServices();
    const { container } = render(<Harness initial={INSTANCE} isDaily />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    await click(/drop to 80 bpm/i);

    const easier = makeInstance({ tonic: 0, hand: 'right', bpm: 80, subdivision: 'quarter' });
    await playAttempt(bus, easier, CLEAN);

    // Grade S on the easier rung, and still no daily multiplier in the itemised
    // breakdown the card shows.
    expect(container.querySelector('.results-grade')?.textContent).toBe('S');
    expect(screen.queryByText('Daily challenge')).toBeNull();
  });
});

describe('back-off copy rules', () => {
  it('coaches rather than shames', async () => {
    const bus = installServices();
    render(<Harness initial={INSTANCE} />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    const offer = screen.getByLabelText(/tempo back-off/i).textContent;
    expect(offer).not.toMatch(/\bwrong\b|\bfailed?\b|\bbad\b/i);
    expect(offer).toMatch(/back up to/i);
  });

  it('names the easier drill in letter names, never notation', async () => {
    const bus = installServices();
    render(<Harness initial={INSTANCE} />);

    await click('Start');
    await playAttempt(bus, INSTANCE, WEAK);

    expect(screen.getByLabelText(/tempo back-off/i).textContent).toMatch(/C major · right hand/);
    expect(document.body.textContent).not.toMatch(/stave|staff notation|clef/i);
  });
});
