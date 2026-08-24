/**
 * @vitest-environment jsdom
 */

/**
 * The battle loop, end to end through the real drill session.
 *
 * A boss fight is a *content* change rather than a second pipeline: it runs on
 * the frozen `useDrillSession`, with a chord timeline handed in through
 * `timelineOverride`. This file asserts the part only an integration can — that
 * a chord played on the input bus becomes a strike, takes HP off a boss, and
 * ends in a diagnosis rather than a verdict.
 *
 * Three claims carry the design:
 *
 *  1. **Damage banks as XP whatever the outcome.** A fight the boss survives
 *     still pays, which is what stops the clock running out from reading as a
 *     loss.
 *  2. **Nothing else is written.** No mastery star, no personal best, no streak
 *     day. This is the scope fence, and it is the one that would fail silently:
 *     a boss quietly certifying a key would gate the player on a skill they had
 *     never passed a drill in.
 *  3. **The combo tier that escalates the mix is the one that scales damage.**
 *     `tierForCombo` from `audio/stems` is the single curve; `core/battle/damage`
 *     cannot import it across the purity boundary, so the correspondence is
 *     asserted here, where both sides are legal.
 *
 * Only the audio engine is faked. Both clocks are controlled: fake timers for the
 * transport, and a stubbed `performance.now()` for the input bus.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createProfile, type Profile } from '../core/profile/profile';
import { noteOff, noteOn } from '../core/scoring/events';
import { COMBO_TIERS } from '../core/progression/xp';
import { damageMultiplierForTier, xpForDamage } from '../core/battle/damage';
import type { Boss } from '../core/battle/boss';
import { InputBus } from '../midi/InputBus';
import { AttemptRecorder } from '../midi/recorder';
import { tierForCombo } from '../audio/stems';
import { bossFromSeed } from '../data/bosses';
import type { Services } from './services';
import { useProfileStore } from './profileStore';
import {
  BATTLE_COUNT_OFF_BEATS,
  timelineForPhase,
  useBattleSession,
  type BattleSession,
} from './useBattleSession';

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

/** Enough of the audio stack for the transport to run without Web Audio. */
function installServices(): { bus: InputBus } {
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

/** A small boss, so a whole fight fits in a test without being slow. */
function testBoss(seed = 'test-boss', phaseCount = 2): Boss {
  return bossFromSeed(seed, { key: 0, phaseCount });
}

/** How far past the last chord the session waits before grading. */
const FINISH_TAIL_MS = 600;
/** Slack past the strike window, so a strike has certainly resolved. */
const STRIKE_SETTLE_MS = 260;

interface PlayOptions {
  /** Milliseconds between the notes of each chord. 0 is simultaneous. */
  readonly spreadMs?: number;
  /** Plays only this many notes of each chord. */
  readonly limit?: number;
  /** Plays nothing at all. */
  readonly silent?: boolean;
}

/**
 * Plays one phase to its end, then waits for the session to settle it.
 *
 * Notes go straight onto the bus with the attempt's own wall clock, which is the
 * same path the virtual keyboard and the P-145 take.
 *
 * Every advance is *relative*, computed against a phase-local origin rather than
 * against the absolute clock. The clock keeps running across phases, so absolute
 * targets go into the past the moment the second phase starts and `advance`
 * would be asked for a negative tick.
 */
async function playPhase(
  session: () => BattleSession,
  bus: InputBus,
  options: PlayOptions = {}
): Promise<void> {
  const line = session().timeline;
  const spread = options.spreadMs ?? 0;
  const startedAt = session().progress.activePhaseIndex;

  /*
   * Where this phase's attempt clock reads zero on the shared wall clock.
   *
   * Derived from the session's own `elapsedMs()` rather than assumed to be
   * "now". The phases run back to back on one wall clock, and the next phase's
   * count-off begins while this helper is still advancing — so by the time it is
   * called again, the new attempt has already been running for some
   * milliseconds. Taking `clockMs` as the origin would offset every note of
   * every phase after the first, and they would all land outside their match
   * windows and read as silence.
   */
  const originMs = clockMs - session().elapsedMs();
  /** Advances to a phase-relative instant, never backwards. */
  const advanceTo = async (phaseMs: number): Promise<void> => {
    await advance(Math.max(0, originMs + phaseMs - clockMs));
  };

  await advanceTo(line.firstNoteMs);

  for (const group of line.groups) {
    /*
     * Stop the moment the phase is over.
     *
     * A phase that is played well drains before its clock runs out, and the
     * session moves straight on. Continuing to advance and publish here would
     * spill this phase's remaining chords into the *next* phase's count-off,
     * where they are the wrong notes at the wrong time — which is how a
     * flawless fight ended up looking like a failed second phase.
     */
    if (session().progress.activePhaseIndex !== startedAt) return;

    await advanceTo(group.timeMs);

    if (options.silent !== true) {
      const notes = options.limit === undefined ? group.notes : group.notes.slice(0, options.limit);

      for (const [i, note] of notes.entries()) {
        if (spread > 0 && i > 0) await advance(spread);
        act(() => {
          bus.publish(noteOn(note, 0, 90), 'virtual');
          bus.publish(noteOff(note, 0), 'virtual');
        });
      }
    }

    // Let the strike window close, so the chord resolves as one strike.
    await advance(STRIKE_SETTLE_MS);
  }

  if (session().progress.activePhaseIndex !== startedAt) return;

  // Past the phase clock, so the phase settles and the fight moves on.
  await advanceTo(line.totalMs + FINISH_TAIL_MS + 400);
}

/** Runs a whole fight with one strategy, to the diagnosis card. */
async function fight(
  session: () => BattleSession,
  bus: InputBus,
  options: PlayOptions = {}
): Promise<void> {
  await act(async () => {
    await session().start();
  });

  // Bounded: a fight is at most its phase count, and looping past that would be
  // a bug rather than a slow test.
  for (let i = 0; i < 8 && session().stage !== 'diagnosis'; i += 1) {
    await playPhase(session, bus, options);
    // Ride out the phase break, if there is one.
    await advance(60);
  }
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

describe('timelineForPhase', () => {
  it('puts one onset group per strike', () => {
    // A chord is N expected notes in one group, not one note carrying N pitches.
    const boss = testBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    expect(timelineForPhase(boss, phase).groups).toHaveLength(phase.strikes);
  });

  it('is polyphonic, so grouped evenness applies', () => {
    const boss = testBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    expect(timelineForPhase(boss, phase).isPolyphonic).toBe(true);
  });

  it('uses a short count-off, so phases do not stack up waiting', () => {
    const boss = testBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    expect(timelineForPhase(boss, phase).spec.countOffBeats).toBe(BATTLE_COUNT_OFF_BEATS);
  });

  it('prescribes no fingering, because chord voicings have none', () => {
    // The fingering tables cover major scales. Fabricating numbers for a chord
    // would be exactly the overclaim hard rule 4 forbids.
    const boss = testBoss();
    const phase = boss.phases[0];
    if (phase === undefined) throw new Error('no phase');

    expect(timelineForPhase(boss, phase).notes.every((n) => n.finger === null)).toBe(true);
  });
});

describe('the fight', () => {
  it('starts ready, with the boss at full HP', () => {
    installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    expect(result.current.stage).toBe('ready');
    expect(result.current.heldPercent).toBe(100);
    expect(result.current.progress.bossHp).toBe(boss.totalHp);
    expect(result.current.diagnosis).toBeNull();
  });

  it('names the chord the phase is asking for', () => {
    installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    expect(result.current.demandedChord?.symbol).toBe(boss.phases[0]?.chords[0]?.symbol);
  });

  it('takes HP off the boss when a demanded chord is played', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await act(async () => {
      await result.current.start();
    });

    const line = result.current.timeline;
    const group = line.groups[0];
    if (group === undefined) throw new Error('no group');

    await advance(group.timeMs);
    act(() => {
      for (const note of group.notes) {
        bus.publish(noteOn(note, 0, 90), 'virtual');
        bus.publish(noteOff(note, 0), 'virtual');
      }
    });
    await advance(STRIKE_SETTLE_MS);

    expect(result.current.progress.damageDealt).toBeGreaterThan(0);
    expect(result.current.heldPercent).toBeLessThan(100);
  });

  it('brings the boss down when every chord is played clean', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus);

    expect(result.current.stage).toBe('diagnosis');
    expect(result.current.diagnosis?.bossFell).toBe(true);
    expect(result.current.heldPercent).toBe(0);
  });

  it('ends in a diagnosis, never a verdict, when the player plays nothing', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus, { silent: true });

    expect(result.current.stage).toBe('diagnosis');
    expect(result.current.diagnosis?.bossFell).toBe(false);
    expect(result.current.diagnosis?.heldPercent).toBe(100);
    expect(result.current.diagnosis?.headline).toMatch(/\bheld\b/i);
  });

  it('never uses defeat vocabulary in a generated diagnosis', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus, { silent: true });

    const diagnosis = result.current.diagnosis;
    const copy = [diagnosis?.headline, diagnosis?.detail, diagnosis?.practiceLabel].join(' ');
    expect(copy).not.toMatch(
      /\b(fail|failed|failure|lose|loses|lost|defeat|defeated|game over|you died)\b/i
    );
  });

  it('rotates the demand between phases', async () => {
    const { bus } = installServices();
    const boss = testBoss('rotation', 2);
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await act(async () => {
      await result.current.start();
    });
    const opening = result.current.phase?.kind;

    await playPhase(() => result.current, bus);
    await advance(120);

    // The second phase asks for something structurally different, which is what
    // stops one memorised shape from clearing a fight.
    expect(opening).toBe('singleChord');
    if (result.current.phase !== null) {
      expect(result.current.phase.kind).toBe('progression');
    }
  });
});

describe('damage banks as XP whatever the outcome', () => {
  it('pays XP for a fight the boss survived', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const before = useProfileStore.getState().profile.totalXp;
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    // Only the root of each chord: partial damage, boss survives.
    await fight(() => result.current, bus, { limit: 1 });

    expect(result.current.diagnosis?.bossFell).toBe(false);
    expect(result.current.progress.damageDealt).toBeGreaterThan(0);
    expect(useProfileStore.getState().profile.totalXp).toBeGreaterThan(before);
  });

  it('pays XP derived from damage alone', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const before = useProfileStore.getState().profile.totalXp;
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus);

    const dealt = result.current.progress.damageDealt;
    expect(useProfileStore.getState().profile.totalXp - before).toBe(xpForDamage(dealt));
  });

  it('keeps the XP earned when the player leaves mid-fight', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const before = useProfileStore.getState().profile.totalXp;
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await act(async () => {
      await result.current.start();
    });

    const group = result.current.timeline.groups[0];
    if (group === undefined) throw new Error('no group');

    await advance(group.timeMs);
    act(() => {
      for (const note of group.notes) {
        bus.publish(noteOn(note, 0, 90), 'virtual');
        bus.publish(noteOff(note, 0), 'virtual');
      }
    });
    await advance(STRIKE_SETTLE_MS);

    act(() => {
      result.current.leave();
    });
    // Lets the XP write flush, which `leave` starts but does not await.
    await advance(20);

    // Walking away must not cost the player XP they had already earned.
    expect(useProfileStore.getState().profile.totalXp).toBeGreaterThan(before);
    expect(result.current.stage).toBe('diagnosis');
  });

  it('records the day as practised', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus);

    // Practice happened, and the SRS scheduler ranks cells by staleness — a
    // player who spent an evening fighting must not be told they were idle.
    expect(useProfileStore.getState().profile.practiceDays).toContain(TODAY_KEY);
  });
});

describe('the scope fence', () => {
  it('writes no mastery cell', async () => {
    /*
     * The silent failure this guards. A boss fight certifying a key would let a
     * player be gated on a skill they had never passed a drill in, and because
     * ghost replay is keyed off the personal-best record, it would also hand the
     * scale drill a ghost of a chord fight.
     */
    const { bus } = installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus);

    expect(Object.keys(useProfileStore.getState().profile.cells)).toHaveLength(0);
  });

  it('writes no personal best', async () => {
    const { bus } = installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus);

    expect(Object.keys(useProfileStore.getState().profile.records)).toHaveLength(0);
  });

  it('never advances the streak', async () => {
    // Streak is Daily-only. Putting it in play here would give the no-lose
    // design something to lose, which is the premise it rests on.
    const { bus } = installServices();
    const boss = testBoss();
    const before = useProfileStore.getState().profile.streak.current;
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus);

    expect(useProfileStore.getState().profile.streak.current).toBe(before);
    expect(useProfileStore.getState().profile.streak.lastCompletedDay).toBeNull();
  });

  it('does not inflate the attempt counter', async () => {
    // A fight must not spend the Daily Challenge's clean-first-attempt bonus.
    const { bus } = installServices();
    const boss = testBoss();
    const { result } = renderHook(() => useBattleSession(boss, { phaseBreakMs: 10 }));

    await fight(() => result.current, bus);

    expect(useProfileStore.getState().profile.totalAttempts).toBe(0);
  });

  it('exposes no player health of any kind', () => {
    installServices();
    const { result } = renderHook(() => useBattleSession(testBoss(), { phaseBreakMs: 10 }));

    const keys = Object.keys(result.current);
    expect(keys).not.toContain('playerHp');
    expect(keys.join(' ')).not.toMatch(/playerHp|lives/i);
  });
});

describe('the combo curve is the one that already exists', () => {
  it('scales damage by the same tiers that escalate the mix', () => {
    /*
     * `core/battle/damage` cannot import `tierForCombo` — `src/core/` is pure by
     * ESLint rule and `audio/` is a sibling layer — so the tier arrives as an
     * argument and the correspondence is asserted here, where both imports are
     * legal. Without this the two curves could drift apart silently, and the
     * damage the player deals would stop matching the mix they hear.
     */
    const ascending = [...COMBO_TIERS].sort((a, b) => a.minCombo - b.minCombo);

    for (const [index, tier] of ascending.entries()) {
      expect(damageMultiplierForTier(tierForCombo(tier.minCombo))).toBe(
        damageMultiplierForTier(index)
      );
    }
  });

  it('reads tier zero below the first stem threshold', () => {
    expect(tierForCombo(0)).toBe(0);
    expect(damageMultiplierForTier(tierForCombo(0))).toBe(1);
  });

  it('escalates damage as the combo climbs through the tiers', () => {
    const multipliers = COMBO_TIERS.map((t) => damageMultiplierForTier(tierForCombo(t.minCombo)));
    expect(Math.max(...multipliers)).toBeGreaterThan(Math.min(...multipliers));
  });
});
