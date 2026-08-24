/**
 * @vitest-environment jsdom
 */

/**
 * The Workshop session, driven end to end through the real drill loop.
 *
 * The unit tests for `core/workshop/loop` prove the tempo judgement and the tests
 * for `data/workshop` prove the material. What only an integration can prove is
 * the part the round plan calls load-bearing: **a Workshop pass must leave the
 * mastery grid, the personal bests and the streak exactly as it found them**,
 * while still crediting the practice that actually happened.
 *
 * That cannot be asserted by reading `useDrillSession` — it is frozen, it writes
 * to whatever cell the instance names, and whether a star lands depends on a
 * lookup in the drill catalogue. So this file runs real attempts and reads the
 * profile afterwards.
 *
 * Only the audio engine is faked, because jsdom has no Web Audio and the room has
 * to be playable on a Mac with no piano attached anyway. Both clocks are
 * controlled: fake timers for the transport, a stubbed `performance.now()` for
 * the input bus.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createProfile, type Profile } from '../core/profile/profile';
import { noteOff, noteOn } from '../core/scoring/events';
import { NUDGE_UP_COMPOSITE, WORKSHOP_NUDGE_STEP } from '../core/workshop/loop';
import { InputBus } from '../midi/InputBus';
import { AttemptRecorder } from '../midi/recorder';
import { roomsForKey } from '../data/workshop';
import type { Services } from './services';
import { useProfileStore } from './profileStore';
import {
  WORKSHOP_COUNT_OFF_BEATS,
  WORKSHOP_DRILL_ID,
  useWorkshopSession,
  type WorkshopSession,
} from './useWorkshopSession';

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

let clockMs = 0;

async function advance(ms: number): Promise<void> {
  clockMs += ms;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Enough of the audio stack for the transport to run without an AudioContext. */
function installServices(): { bus: InputBus } {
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

  return { bus };
}

function setProfile(mutate: (profile: Profile) => Profile = (p) => p): void {
  useProfileStore.setState({
    profile: mutate(createProfile(TODAY.toISOString())),
    loaded: true,
    loadNotice: null,
    decayOnLoad: null,
  });
}

/** The ii–V–I room in C: three chords, the canonical progression. */
function progressionRoomId(): string {
  const room = roomsForKey(0).find((r) => r.kind === 'progression');
  if (room === undefined) throw new Error('expected a progression room in C');
  return room.id;
}

/** The C major scale room. */
function scaleRoomId(): string {
  const room = roomsForKey(0).find((r) => r.kind === 'scale');
  if (room === undefined) throw new Error('expected a scale room in C');
  return room.id;
}

/** How far past the last note the session waits before grading. */
const FINISH_TAIL_MS = 600;

/**
 * Runs one pass to completion.
 *
 * `play` selects which expected notes actually get played, so a test can stage a
 * flawless pass or a scrappy one. Notes go straight onto the bus with the
 * attempt's own clock — the same path the virtual keyboard and the P-145 take.
 */
async function runPass(
  session: () => WorkshopSession,
  bus: InputBus,
  options: { play?: (index: number) => boolean; first?: boolean } = {}
): Promise<void> {
  const play = options.play ?? (() => true);
  const line = session().drill.timeline;

  await act(async () => {
    if (options.first === false) await session().again();
    else await session().begin();
  });

  await advance(line.firstNoteMs);
  let elapsed = line.firstNoteMs;

  for (const note of line.notes) {
    await advance(Math.max(0, note.timeMs - elapsed));
    elapsed = Math.max(elapsed, note.timeMs);
    if (!play(note.index)) continue;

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

describe('a room rides the ordinary drill loop', () => {
  it('plays the room\'s own material, not a scale derived from the instance', () => {
    // The proof that `timelineOverride` was honoured: a ii-V-I is three onsets of
    // four notes, where a C major scale would be fifteen single notes.
    installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));

    const timeline = result.current?.drill.timeline;
    expect(timeline?.groups).toHaveLength(3);
    expect(timeline?.isPolyphonic).toBe(true);
    expect(timeline?.notes).toHaveLength(12);
  });

  it('counts a chord as one onset group, so grouped evenness applies', () => {
    installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));

    for (const group of result.current?.drill.timeline.groups ?? []) {
      expect(group.notes).toHaveLength(4);
    }
  });

  it('counts the player in briefly rather than with a full bar', () => {
    // Four beats of clicking between passes of a two-bar figure is most of the
    // elapsed time, which is what makes a loop feel ceremonial.
    installServices();
    const { result } = renderHook(() => useWorkshopSession(scaleRoomId()));
    expect(result.current?.drill.timeline.spec.countOffBeats).toBe(WORKSHOP_COUNT_OFF_BEATS);
  });

  it('grades a pass with the same scorer the drill screen uses', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    expect(result.current?.drill.outcome?.result.grade).toBe('S');
    expect(result.current?.drill.outcome?.result.accuracy).toBe(100);
  });

  it('scores a flawless chord pass fairly rather than capping it at a C', async () => {
    /*
     * The Wave 0 grouped-evenness contract, observed from the far end. Before it,
     * a perfectly simultaneous chord performance scored *zero* on evenness — and
     * got worse the better it was played — capping the composite at 80.
     */
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    expect(result.current?.drill.outcome?.result.evenness.score).toBeGreaterThan(85);
    expect(result.current?.drill.outcome?.result.composite).toBeGreaterThan(95);
  });

  it('returns null for a room that does not exist', () => {
    // A bad id must not crash the screen; it must be a room that is not there.
    installServices();
    const { result } = renderHook(() => useWorkshopSession('room/nonsense/0'));
    expect(result.current).toBeNull();
  });
});

describe('the scope fence', () => {
  it('writes no mastery star, however clean the pass', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    expect(result.current?.drill.outcome?.result.grade).toBe('S');
    expect(result.current?.drill.outcome?.certifiesMastery).toBe(false);
    expect(result.current?.drill.outcome?.tierUpgraded).toBe(false);

    const cells = useProfileStore.getState().profile.cells;
    for (const cell of Object.values(cells)) {
      expect(cell.tier).toBe('none');
    }
  });

  it('writes no personal best, so ghost replay cannot pick up a room', async () => {
    // `useGhostReplay` loads from `profile.records[cellId]`. A room writing there
    // would replay a looped progression over whatever drill shares the cell.
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    expect(useProfileStore.getState().profile.records).toEqual({});
    expect(result.current?.drill.outcome?.isPersonalBest).toBe(false);
  });

  it('does not inflate the rolling mean the scheduler ranks on', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    const cells = useProfileStore.getState().profile.cells;
    for (const cell of Object.values(cells)) {
      expect(cell.meanComposite).toBe(0);
      expect(cell.bestBpm).toBe(0);
    }
  });

  it('never touches the streak', async () => {
    // The streak is Daily-only. A practice room must not advance it and must not
    // be able to cost it either.
    const { bus } = installServices();
    const before = useProfileStore.getState().profile.streak;

    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    expect(useProfileStore.getState().profile.streak).toEqual(before);
    expect(result.current?.drill.outcome?.streakAdvanced).toBe(false);
  });

  it('does not spend the Daily Challenge clean-first bonus', async () => {
    /*
     * The reason `countsAttempts: false` exists. The attempt counter decides
     * whether the daily bonus is still available, and a room looped eleven times
     * would spend it permanently on runs that were never the daily.
     */
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));

    await runPass(() => result.current!, bus);
    await runPass(() => result.current!, bus, { first: false });

    expect(result.current?.drill.attemptCount()).toBe(0);
  });

  it('files the practice under a cell id the stats layer can still read', async () => {
    /*
     * The fence cuts both ways. Writing a star would be dishonest; making the
     * practice *vanish* would be its own kind of dishonesty, and an unparseable
     * cell id returns `null` from `parseCellCoordinates` and drops the attempt
     * out of every chart with no error anywhere.
     */
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    const log = useProfileStore.getState().profile.attemptLog;
    expect(log).toHaveLength(1);
    expect(log[0]?.cellId.split(':')).toHaveLength(3);
    expect(log[0]?.cellId.startsWith(`${WORKSHOP_DRILL_ID}:`)).toBe(true);
  });

  it('still credits the day as practised, because the player did practise', async () => {
    // The SRS scheduler ranks by staleness. A player who spends an evening in the
    // Workshop must not be told the next morning that they neglected the key.
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    expect(useProfileStore.getState().profile.practiceDays).toContain('2026-03-10');
  });

  it('awards XP, because the work was real', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    expect(useProfileStore.getState().profile.totalXp).toBeGreaterThan(0);
  });
});

describe('the loop', () => {
  it('folds each finished pass into the loop state exactly once', async () => {
    // Counting one pass twice would nudge the tempo on the evidence of a single
    // run — which is the guard the two-pass rule exists to provide.
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));

    await runPass(() => result.current!, bus);
    expect(result.current?.loop.passes).toBe(1);

    await runPass(() => result.current!, bus, { first: false });
    expect(result.current?.loop.passes).toBe(2);
    expect(result.current?.loop.composites).toHaveLength(2);
  });

  it('suggests pushing the tempo after two clean passes', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId(), { bpm: 80 }));

    await runPass(() => result.current!, bus);
    expect(result.current?.nudge.direction).toBe('hold');

    await runPass(() => result.current!, bus, { first: false });
    expect(result.current?.loop.composites.every((c) => c >= NUDGE_UP_COMPOSITE)).toBe(true);
    expect(result.current?.nudge.direction).toBe('up');
    expect(result.current?.nudge.targetBpm).toBe(80 + WORKSHOP_NUDGE_STEP);
  });

  it('rebuilds the material when the tempo is nudged, rather than replaying it faster', () => {
    installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId(), { bpm: 80 }));

    const before = result.current?.drill.timeline.msPerNote;

    act(() => {
      result.current?.nudgeTempo('up');
    });

    expect(result.current?.bpm).toBe(85);
    expect(result.current?.drill.timeline.msPerNote).toBeLessThan(before ?? 0);
  });

  it('resets the clean run when the tempo changes', async () => {
    // Evidence about 80 bpm says nothing about 85. Carrying a clean run across a
    // change would let two comfortable passes nudge the player twice.
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId(), { bpm: 80 }));

    await runPass(() => result.current!, bus);
    await runPass(() => result.current!, bus, { first: false });
    expect(result.current?.loop.cleanRun).toBe(2);

    act(() => {
      result.current?.nudgeTempo('up');
    });

    expect(result.current?.loop.cleanRun).toBe(0);
    expect(result.current?.nudge.direction).toBe('hold');
  });

  it('keeps the session history across a tempo change', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId(), { bpm: 80 }));
    await runPass(() => result.current!, bus);

    act(() => {
      result.current?.setBpm(100);
    });

    expect(result.current?.bpm).toBe(100);
    expect(result.current?.loop.passes).toBe(1);
    expect(result.current?.loop.composites).toHaveLength(1);
  });

  it('loops without passing through the idle overlay', async () => {
    /*
     * The training-room feel, asserted rather than described. `again()` uses
     * `restart`, which tears the attempt down without announcing `idle` — and
     * `idle` is the phase the "Ready?" prompt mounts on. A loop that returned to
     * idle would ask the player to confirm a decision they already made.
     */
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);
    expect(result.current?.drill.phase).toBe('results');

    await act(async () => {
      await result.current?.again();
    });

    expect(result.current?.drill.phase).toBe('countOff');
  });

  it('stops back to idle when the player actually stops', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(progressionRoomId()));
    await runPass(() => result.current!, bus);

    act(() => {
      result.current?.stop();
    });

    expect(result.current?.drill.phase).toBe('idle');
  });

  it('suggests backing off after two scrappy passes', async () => {
    // Half the notes missed puts the composite well under a C.
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(scaleRoomId(), { bpm: 80 }));

    const half = (index: number): boolean => index % 2 === 0;
    await runPass(() => result.current!, bus, { play: half });
    await runPass(() => result.current!, bus, { play: half, first: false });

    expect(result.current?.nudge.direction).toBe('down');
    expect(result.current?.nudge.targetBpm).toBe(75);
  });

  it('never shames the player, whatever the run looked like', async () => {
    const { bus } = installServices();
    const { result } = renderHook(() => useWorkshopSession(scaleRoomId(), { bpm: 80 }));

    await runPass(() => result.current!, bus, { play: () => false });
    await runPass(() => result.current!, bus, { play: () => false, first: false });

    expect(result.current?.nudge.message).not.toMatch(/\b(fail|failed|wrong|bad|lose|lost)\b/i);
  });
});
