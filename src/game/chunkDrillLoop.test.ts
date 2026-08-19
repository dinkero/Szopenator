/**
 * @vitest-environment jsdom
 */

/**
 * The chunk drill, end to end through the real drill session.
 *
 * `data/chunkDrills`, `core/exercise/chunkTimeline` and `core/fingering/chunks`
 * were ~1900 lines of complete, heavily tested code that nothing outside their own
 * tests imported. The unit tests could not catch that, because none of the code
 * was wrong — it simply had no caller. So this file asserts the part only an
 * integration can: that a chunk instance flows through `useDrillSession` on the
 * same path as a scale run.
 *
 * Two claims are made here, and the second is the one that needed design work:
 *
 *  1. **A chunk timeline is an ordinary `NoteTimeline`.** It is built, played,
 *     graded and archived by exactly the same code, with no second scoring path.
 *  2. **A chunk pass certifies nothing.** It is attributed to the parent scale's
 *     cell on purpose, so without a gate one easy five-note loop would award the
 *     whole scale a bronze star, a `bestBpm` and a personal best — and because
 *     ghost replay is keyed off that record, the scale's ghost would silently
 *     become a chunk loop.
 *
 * Only the audio engine is faked, because Web Audio does not exist in jsdom and
 * the drill must be playable on a machine with no piano and no speakers anyway.
 * Both clocks are controlled: fake timers for the transport's `setTimeout`s, and a
 * stubbed `performance.now()` for the input bus's attempt clock.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createProfile, type Profile } from '../core/profile/profile';
import { noteOff, noteOn } from '../core/scoring/events';
import { buildChunkTimeline } from '../core/exercise/chunkTimeline';
import type { MasteryCell } from '../core/progression/mastery';
import { InputBus } from '../midi/InputBus';
import { AttemptRecorder } from '../midi/recorder';
import { instanceFromChunk, makeInstance, type DrillInstance } from '../data/drills';
import { chunkInstancesFor } from '../data/chunkDrills';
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

/** Local noon, so `todayKey()`'s local-midnight arithmetic is unambiguous. */
const TODAY = new Date(2026, 2, 10, 12, 0, 0);
const TODAY_KEY = '2026-03-10';

let clockMs = 0;

async function advance(ms: number): Promise<void> {
  clockMs += ms;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/**
 * Enough of the audio stack for the transport to run.
 *
 * The count-off resolves at the timeline's own first note, derived from the bpm
 * the session set, so the attempt anchor lands on the current `performance.now()`
 * — the relationship the real metronome produces, without an AudioContext.
 */
function installServices(): { bus: InputBus; recorder: AttemptRecorder } {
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
    midi: { connect: () => Promise.resolve(false), subscribe: () => noop },
    keyboard: { attach: noop, detach: noop },
    sampler: { preload: noop, releaseAll: noop },
  } as unknown as Services;

  return { bus, recorder };
}

function setProfile(mutate: (profile: Profile) => Profile = (p) => p): void {
  useProfileStore.setState({
    profile: mutate(createProfile(TODAY.toISOString())),
    loaded: true,
    loadNotice: null,
    decayOnLoad: null,
  });
}

function cellOf(cellId: string): MasteryCell | undefined {
  return useProfileStore.getState().profile.cells[cellId];
}

/** The C major right-hand chunk: a thumb-under on the 4th, looped. */
function chunkInstance(options: { bpm?: number } = {}): DrillInstance {
  const [chunk] = chunkInstancesFor({
    tonic: 0,
    hand: 'right',
    bpm: options.bpm ?? 70,
    subdivision: 'quarter',
  });
  if (chunk === undefined) throw new Error('expected a crossing in C major, right hand');
  return instanceFromChunk(chunk);
}

/** How far past the last note the session waits before grading. */
const FINISH_TAIL_MS = 600;

/**
 * Runs one attempt to completion, playing every note on the beat.
 *
 * Notes are published straight onto the bus with the attempt's own wall clock, so
 * this is the same path the virtual keyboard and the P-145 take.
 */
async function runAttempt(
  session: () => DrillSession,
  bus: InputBus,
  play: (noteCount: number) => number[] = (count) => Array.from({ length: count }, (_, i) => i)
): Promise<DrillOutcome> {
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

  const outcome = session().outcome;
  if (outcome === null) throw new Error('the attempt did not produce an outcome');
  return outcome;
}

beforeEach(() => {
  clockMs = 0;
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
  vi.spyOn(performance, 'now').mockImplementation(() => clockMs);
  window.HTMLCanvasElement.prototype.getContext = () => null;
  setProfile();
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

describe('a chunk drill runs on the ordinary pipeline', () => {
  it('builds the looped chunk timeline, not a scale', () => {
    // The proof that `useDrillSession` honoured the chunk plan: a whole C major
    // scale up and down is 15 notes, and this is the chunk's 5 notes × 4 passes.
    installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));

    const expected = buildChunkTimeline(instance.chunk!.segment, {
      bpm: instance.bpm,
      subdivision: instance.subdivision,
      repeats: instance.chunk!.repeats,
      countOffBeats: 4,
    }).timeline;

    expect(result.current.timeline.notes).toHaveLength(expected.notes.length);
    expect(result.current.timeline.notes.map((n) => n.note)).toEqual(
      expected.notes.map((n) => n.note)
    );
  });

  it('still builds a scale for an ordinary instance', () => {
    installServices();
    const scale = makeInstance({ tonic: 0, hand: 'right', bpm: 70, subdivision: 'quarter' });
    const { result } = renderHook(() => useDrillSession(scale));
    expect(result.current.timeline.notes).toHaveLength(15);
  });

  it('flags the crossing on every pass of the loop', () => {
    // The crossing is what the drill is about, so it must be highlighted each
    // time round rather than only on the first pass.
    installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));

    const crossings = result.current.timeline.notes.filter((n) => n.isCrossing);
    expect(crossings).toHaveLength(instance.chunk!.repeats);
  });

  it('carries prescribed fingers on the notes, for display only', () => {
    installServices();
    const { result } = renderHook(() => useDrillSession(chunkInstance()));
    for (const note of result.current.timeline.notes) {
      expect(note.finger).not.toBeNull();
    }
  });

  it('is graded by the same scorer, with no second scoring path', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useDrillSession(chunkInstance()));
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.result.grade).toBe('S');
    expect(outcome.result.accuracy).toBe(100);
    expect(outcome.result.expectedNoteCount).toBe(result.current.timeline.notes.length);
  });

  it('awards XP, because the player did the work', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useDrillSession(chunkInstance()));
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.xp.total).toBeGreaterThan(0);
    expect(useProfileStore.getState().profile.totalXp).toBe(outcome.xp.total);
  });
});

describe('a chunk pass certifies nothing', () => {
  it('awards no mastery star, however clean the pass', async () => {
    /*
     * The hazard this whole gate exists for. A perfect chunk pass grades S at
     * 70 bpm, which `tierForAttempt` reads as bronze — and the cell it would
     * write to is the parent *scale's*. One easy loop would certify a scale the
     * player may not be able to play at all.
     */
    const { bus } = installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.result.grade).toBe('S');
    expect(cellOf(instance.cellId)?.tier).toBe('none');
    expect(outcome.tierUpgraded).toBe(false);
    expect(outcome.certifiesMastery).toBe(false);
  });

  it('does not claim a tempo the scale was never played at', async () => {
    // `bestBpm` is what `suggestedBpm` and the tree's silver gate read, so a
    // chunk-inflated value would push the player onto tempos they never reached.
    const { bus } = installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));
    await runAttempt(() => result.current, bus);

    expect(cellOf(instance.cellId)?.bestBpm).toBe(0);
  });

  it('does not inflate the cell rolling mean the scheduler reads', async () => {
    const { bus } = installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));
    await runAttempt(() => result.current, bus);

    expect(cellOf(instance.cellId)?.meanComposite).toBe(0);
  });

  it('writes no personal best, so ghost replay cannot pick up a chunk', async () => {
    /*
     * `useGhostReplay` loads the ghost from `profile.records[cellId]`. A chunk
     * writing there would make the *scale's* ghost a five-note loop played twenty
     * times — a ghost of a performance that never happened. A wrong ghost is worse
     * than no ghost, which is the same reasoning `ghostArchive` uses when it
     * refuses to guess a filename.
     */
    const { bus } = installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));
    const outcome = await runAttempt(() => result.current, bus);

    expect(useProfileStore.getState().profile.records[instance.cellId]).toBeUndefined();
    expect(outcome.isPersonalBest).toBe(false);
  });

  it('never overwrites an existing scale best with a chunk pass', async () => {
    // The destructive version of the case above: `withRecord` replaces the whole
    // record, `archivedFile` included, so a chunk would take the scale's ghost
    // with it.
    setProfile((profile) => ({
      ...profile,
      records: {
        'scaleRunner:0:right': {
          cellId: 'scaleRunner:0:right',
          bpm: 100,
          composite: 88,
          grade: 'B',
          evenness: 80,
          accuracy: 95,
          maxCombo: 14,
          achievedAt: '2026-03-01T10:00:00.000Z',
          archivedFile: 'scale-best.mid',
        },
      },
    }));

    const { bus } = installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));
    await runAttempt(() => result.current, bus);

    const record = useProfileStore.getState().profile.records[instance.cellId];
    expect(record?.composite).toBe(88);
    expect(record?.archivedFile).toBe('scale-best.mid');
  });

  it('never downgrades a star the scale already earned', async () => {
    setProfile((profile) => ({
      ...profile,
      cells: {
        'scaleRunner:0:right': {
          id: 'scaleRunner:0:right',
          tier: 'silver',
          meanComposite: 94,
          attempts: 6,
          lastPracticedDay: '2026-03-01',
          bestBpm: 100,
        },
      },
    }));

    const { bus } = installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));
    await runAttempt(() => result.current, bus);

    const cell = cellOf(instance.cellId);
    expect(cell?.tier).toBe('silver');
    expect(cell?.meanComposite).toBe(94);
    expect(cell?.bestBpm).toBe(100);
  });
});

describe('a chunk pass still counts as practice', () => {
  it('records the day and the attempt, so the scheduler is not misled', async () => {
    /*
     * The other half of the gate, and the reason it is not simply "skip the cell".
     * The SRS scheduler ranks cells by staleness, so a player who spends a session
     * drilling one crossing must not be told the next morning that they have
     * neglected that key. What they must not get is a star.
     */
    const { bus } = installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));
    await runAttempt(() => result.current, bus);

    const cell = cellOf(instance.cellId);
    expect(cell?.attempts).toBe(1);
    expect(cell?.lastPracticedDay).toBe(TODAY_KEY);
    expect(useProfileStore.getState().profile.practiceDays).toContain(TODAY_KEY);
  });

  it('logs the attempt, so the stats charts show the session honestly', async () => {
    const { bus } = installServices();
    const instance = chunkInstance();
    const { result } = renderHook(() => useDrillSession(instance));
    await runAttempt(() => result.current, bus);

    const log = useProfileStore.getState().profile.attemptLog;
    expect(log).toHaveLength(1);
    expect(log[0]?.cellId).toBe(instance.cellId);
    expect(log[0]?.day).toBe(TODAY_KEY);
  });

  it('counts towards the player total attempts', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useDrillSession(chunkInstance()));
    await runAttempt(() => result.current, bus);

    expect(useProfileStore.getState().profile.totalAttempts).toBe(1);
  });

  it('leaves a Scale Runner pass certifying exactly as before', async () => {
    // The gate must be narrow. If this fails, the chunk fix has broken the drill
    // the whole game is built on.
    const { bus } = installServices();
    const scale = makeInstance({ tonic: 0, hand: 'right', bpm: 70, subdivision: 'quarter' });
    const { result } = renderHook(() => useDrillSession(scale));
    const outcome = await runAttempt(() => result.current, bus);

    expect(outcome.certifiesMastery).toBe(true);
    expect(outcome.result.grade).toBe('S');
    expect(cellOf(scale.cellId)?.tier).toBe('bronze');
    expect(cellOf(scale.cellId)?.bestBpm).toBe(70);
    expect(useProfileStore.getState().profile.records[scale.cellId]?.composite).toBeGreaterThan(0);
  });
});
