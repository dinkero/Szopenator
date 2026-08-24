/**
 * The battle loop: chord timeline in, strikes out, XP banked.
 *
 * Wraps the **frozen** `useDrillSession` rather than reimplementing it. That
 * hook already owns the count-off, the audio-clock anchor, the live scorer, the
 * recorder and the final grade, and `buildChordTimeline` emits a plain
 * `NoteTimeline` — the exact contract the lane, the scorer and the recorder all
 * speak. So a boss fight is a *content* change, not a second pipeline, and
 * nothing below this file can tell that it is being driven by a boss.
 *
 * Three of `useDrillSession`'s options carry the whole adaptation:
 *
 *  - `timelineOverride` — the phase's chords, laid out by `buildChordTimeline`.
 *  - `countsAttempts: false` — a fight must not spend the Daily Challenge's
 *    clean-first-attempt bonus. That bonus is for the daily, and a player who
 *    fought a boss first would find it silently gone.
 *  - `restart()` — a phase transition goes straight into the next count-off
 *    without the idle "Ready?" overlay between them.
 *
 * ## What this hook deliberately does not do
 *
 * It never writes a mastery star, a personal best, or a streak day. Battle
 * awards XP only. `useDrillSession` *would* write those — it is the drill loop —
 * so the instance handed to it points at a real cell and `certifiesMastery`
 * gates the star, but the fight's own reward is computed here from damage and
 * banked separately. The scope fence is asserted in the tests.
 *
 * There is also no player HP anywhere in this file, and no state meaning the
 * player was defeated. The boss has HP; the phase has a clock.
 *
 * ## Where a strike comes from
 *
 * A strike is "everything that sounded in one onset group's window". The input
 * bus publishes individual notes, so they are collected against the group the
 * timeline expects and resolved when the window closes — which is what makes a
 * rolled chord *one* strike rather than four, and is the reason
 * `matchChordAttempt` sees a chord at all.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildChordTimeline, type NoteTimeline } from '../core/exercise/timeline';
import { CHORD_MATCH_WINDOW_MS } from '../core/scoring/scoring';
import { levelForXp } from '../core/progression/xp';
import { withPracticeDay } from '../core/profile/profile';
import type { Boss, BossPhase, PhaseChord } from '../core/battle/boss';
import { phaseChordSequence } from '../core/battle/boss';
import {
  concludeBattle,
  currentChord,
  currentPhase,
  heldPercent,
  initialProgress,
  resolveStrike,
  type BattleProgress,
  type ResolvedStrike,
} from '../core/battle/phase';
import { xpForDamage } from '../core/battle/damage';
import { diagnose, type Diagnosis } from '../core/battle/diagnosis';
import { tierForCombo } from '../audio/stems';
import { makeInstance, type DrillInstance } from '../data/drills';
import { useDrillSession, type DrillPhase } from './useDrillSession';
import { getServices } from './services';
import { flushProfileSave, todayKey, useProfileStore } from './profileStore';

/** How the battle screen is currently presenting itself. */
export type BattleStage =
  /** Before the fight: the boss is named and the phases are listed. */
  | 'ready'
  /** A phase is running — count-off or playing. */
  | 'fighting'
  /** Between phases, briefly, so the demand change is legible. */
  | 'phaseBreak'
  /** The fight is over and the diagnosis card is up. */
  | 'diagnosis';

export interface BattleSession {
  readonly boss: Boss;
  readonly stage: BattleStage;
  readonly progress: BattleProgress;
  /** The live phase, or `null` once the fight is over. */
  readonly phase: BossPhase | null;
  /** The chord the fight is asking for right now, or `null`. */
  readonly demandedChord: PhaseChord | null;
  /** Boss HP left, as a whole percentage. A progress fact, never a verdict. */
  readonly heldPercent: number;
  /** Set once the fight ends. */
  readonly diagnosis: Diagnosis | null;
  /** XP banked from damage dealt. Paid whatever the outcome. */
  readonly xpEarned: number;
  /** The most recent resolved strike, for hit juice. */
  readonly lastStrike: ResolvedStrike | null;
  /** The drill phase underneath, so the screen can show the count-off. */
  readonly drillPhase: DrillPhase;
  /** Count-off beat currently sounding, 1-based. 0 when not counting off. */
  readonly countOffBeat: number;
  /** Notes currently held, for the keyboard diagram. */
  readonly heldNotes: readonly number[];
  /** Live combo, for the HUD and the damage tier. */
  readonly combo: number;
  /** Timeline of the live phase, for the lane. */
  readonly timeline: NoteTimeline;
  /** Attempt time in ms; read from a ref, for the animation loop. */
  readonly elapsedMs: () => number;

  /** Begins the fight. Must be called from a user gesture. */
  start: () => Promise<void>;
  /** Ends the fight early. Damage already dealt still banks. */
  leave: () => void;
}

/**
 * Beats of count-off before a phase.
 *
 * Two rather than the drill's four. A fight has several phases and a full bar
 * before each one turns the pacing into waiting; two beats is still enough to
 * establish the pulse the chords are landing on.
 */
export const BATTLE_COUNT_OFF_BEATS = 2;

/** How long the phase-break card is held, in milliseconds. */
export const PHASE_BREAK_MS = 1400;

/**
 * Slack after the last chord's onset, before a phase is settled.
 *
 * Sized by a race that has to be won twice over.
 *
 * `useDrillSession` schedules its own completion 600 ms past the end of the
 * timeline, and that completion calls `finish()`, which grades the attempt and
 * writes a mastery star, a personal best and an attempt count — none of which a
 * boss fight may do. So the phase clock must fire first.
 *
 * It also must not fire *too* early. The last chord's strike is only resolved
 * once its 200 ms match window has closed, and the strike collector ignores
 * input unless the drill is still `playing`. A phase clock set past the drill's
 * own finish would therefore have the final chord of every phase silently read
 * as silence — which is exactly what happened before this number was derived
 * rather than guessed.
 *
 * The window that satisfies both is `CHORD_MATCH_WINDOW_MS` (200) plus a little,
 * against the drill's 600. 320 ms sits comfortably inside it.
 */
export const PHASE_TAIL_MS = 320;

/**
 * Builds the timeline for one phase.
 *
 * One onset group per strike, which is what makes a chord *N expected notes in
 * one group* rather than one note carrying N pitches — the distinction Wave 0
 * established and the thing grouped evenness and this hook both read.
 */
export function timelineForPhase(boss: Boss, phase: BossPhase): NoteTimeline {
  return buildChordTimeline({
    chords: phaseChordSequence(phase).map((chord) => ({
      notes: chord.notes,
      symbol: chord.symbol,
    })),
    bpm: boss.bpm,
    beatsPerChord: phase.beatsPerChord,
    countOffBeats: BATTLE_COUNT_OFF_BEATS,
  }).timeline;
}

/**
 * The drill instance a phase runs as.
 *
 * `useDrillSession` needs one for its bpm, tonic and cell attribution, and the
 * timeline override means it never actually builds a scale from it. The cell it
 * names is real, but nothing here lets a fight write to it: `certifiesMastery`
 * is what gates the star, and this hook's own reward path is XP from damage.
 */
function instanceForBoss(boss: Boss): DrillInstance {
  return makeInstance({
    tonic: boss.key.tonic,
    hand: 'right',
    bpm: boss.bpm,
    subdivision: 'quarter',
  });
}

/** A note that sounded, with its onset on the attempt clock. */
interface SoundedNote {
  readonly note: number;
  readonly timeMs: number;
}

export interface BattleSessionOptions {
  /**
   * Overrides the phase-break duration, for tests.
   *
   * A test that waited 1.4 s per phase transition would spend most of its time
   * asleep, and a fake timer would have to be threaded through the audio engine
   * as well.
   */
  readonly phaseBreakMs?: number;
}

export function useBattleSession(
  boss: Boss,
  options: BattleSessionOptions = {}
): BattleSession {
  const phaseBreakMs = options.phaseBreakMs ?? PHASE_BREAK_MS;
  const services = getServices();
  const updateProfile = useProfileStore((s) => s.update);

  const [progress, setProgress] = useState<BattleProgress>(() => initialProgress(boss));
  const [stage, setStage] = useState<BattleStage>('ready');
  const [lastStrike, setLastStrike] = useState<ResolvedStrike | null>(null);
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null);
  const [xpEarned, setXpEarned] = useState(0);

  const instance = useMemo(() => instanceForBoss(boss), [boss]);

  /*
   * Which phase is *playing*, as distinct from which phase the progress says is
   * live. The two genuinely differ, and conflating them was a bug.
   *
   * `progress.activePhaseIndex` advances the instant a phase's HP hits zero,
   * which can happen several strikes before its clock runs out. The timeline
   * being played is not free to change at that moment — `useDrillSession` is
   * mid-attempt against it, and swapping `timelineOverride` underneath a running
   * attempt would leave the lane, the scorer and the recorder describing
   * different music.
   *
   * So the running phase advances only at a real phase transition, in `endPhase`.
   * Draining a phase early ends it early through the same door, rather than by
   * the timeline silently becoming a different one.
   */
  const [runningPhaseIndex, setRunningPhaseIndex] = useState(0);

  /**
   * Set when the next phase is ready to start but its timeline has not yet been
   * handed to the drill session. Cleared by the effect that starts it.
   *
   * A ref rather than state: nothing renders from it, and it is a
   * "do this after the next commit" signal rather than a fact about the screen.
   * As state it would also force a setState inside the effect that consumes it,
   * which is the cascading-render pattern the lint rule exists to prevent — on a
   * screen that is simultaneously driving a canvas lane.
   */
  const pendingRestartRef = useRef(false);

  const activePhase = boss.phases[runningPhaseIndex] ?? boss.phases[0] ?? null;

  /*
   * The timeline for the playing phase.
   *
   * Falls back to the first phase once the fight is over rather than going null:
   * `useDrillSession` needs a timeline at every render, and a hook that changed
   * shape at the end of a fight would violate the rules of hooks. Nothing is
   * played against it — the drill is not running by then.
   */
  const timeline = useMemo(
    () => (activePhase === null ? null : timelineForPhase(boss, activePhase)),
    [boss, activePhase]
  );

  const session = useDrillSession(instance, {
    timelineOverride: timeline,
    countOffBeatsOverride: BATTLE_COUNT_OFF_BEATS,
    // A fight must not spend the Daily Challenge's clean-first-attempt bonus.
    countsAttempts: false,
  });

  /*
   * Refs, because the input handler runs on the hot path.
   *
   * The bus publishes a note at a time and the strike collector has to see the
   * current progress without being torn down and resubscribed on every state
   * change — a resubscribe mid-chord would drop the notes either side of it.
   * Synced in an effect rather than during render, so a discarded concurrent
   * render cannot publish state that was never committed.
   */
  const progressRef = useRef(progress);
  const stageRef = useRef(stage);
  const comboRef = useRef(0);

  const runningPhaseIndexRef = useRef(0);

  useEffect(() => {
    progressRef.current = progress;
    stageRef.current = stage;
    runningPhaseIndexRef.current = runningPhaseIndex;
  }, [progress, stage, runningPhaseIndex]);

  /**
   * `endPhase`, reachable before it is declared.
   *
   * Two callers need to end a phase and both are defined above it: the strike
   * collector, when a phase drains early, and the phase clock, when it runs out.
   * `endPhase` in turn depends on the strike collector, so the cycle has to be
   * broken somewhere — a ref is the standard way, and it also means neither
   * caller re-subscribes when `endPhase`'s own dependencies change.
   */
  const endPhaseRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    comboRef.current = session.live.combo;
  }, [session.live.combo]);

  /*
   * The drill phase, in a ref as well as in state.
   *
   * The strike collector needs to know whether the drill is playing, but reading
   * `session.phase` inside the subscription would make the phase a dependency of
   * the effect that owns it — so every count-off-to-playing transition would
   * unsubscribe and resubscribe. That tears the listener down mid-attempt, and a
   * note arriving in that window is simply dropped, which at chord density means
   * losing a tone out of a strike the player did land.
   */
  const drillPhaseRef = useRef<DrillPhase>(session.phase);
  useEffect(() => {
    drillPhaseRef.current = session.phase;
  }, [session.phase]);

  /** Notes collected for the strike currently being assembled. */
  const pendingRef = useRef<SoundedNote[]>([]);
  /** Group index the pending notes belong to. */
  const pendingGroupRef = useRef<number | null>(null);
  /**
   * Which phase run the collected notes belong to.
   *
   * Bumped at every phase boundary. A strike timer armed in one phase can fire
   * during the next, and this is what stops those notes being misfiled as a
   * strike against a chord the player has not been shown.
   */
  const generationRef = useRef(0);
  const pendingGenerationRef = useRef(0);
  const strikeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const phaseBreakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Cancels both pending timers. One place, so none can be forgotten. */
  const clearTimers = useCallback((): void => {
    if (strikeTimerRef.current !== null) {
      clearTimeout(strikeTimerRef.current);
      strikeTimerRef.current = null;
    }
    if (phaseBreakTimerRef.current !== null) {
      clearTimeout(phaseBreakTimerRef.current);
      phaseBreakTimerRef.current = null;
    }
  }, []);

  /**
   * Banks XP for damage dealt.
   *
   * Deliberately a function of damage alone. A fight that ends with the boss
   * standing still pays, which is what stops the clock running out from reading
   * as a loss — the player always leaves with something earned.
   *
   * Writes `totalXp` and the practice day, and nothing else. No mastery cell, no
   * personal best, no streak: those are claims about certified ability and about
   * showing up for the daily, and a boss fight makes neither.
   */
  const bankXp = useCallback(
    async (damageDealt: number): Promise<number> => {
      const xp = xpForDamage(damageDealt);
      if (xp <= 0) return 0;

      const day = todayKey();
      const before = useProfileStore.getState().profile.totalXp;

      updateProfile((current) => {
        const next = { ...current, totalXp: current.totalXp + xp };
        return withPracticeDay(next, day);
      });

      // XP just earned must not sit in a debounce timer.
      await flushProfileSave();

      if (levelForXp(before + xp) > levelForXp(before)) services.sfx.levelUp();
      return xp;
    },
    [updateProfile, services]
  );

  /** Ends the fight, banks the XP and raises the diagnosis card. */
  const finishBattle = useCallback(
    (finalProgress: BattleProgress): void => {
      const concluded = concludeBattle(boss, finalProgress);

      setProgress(concluded);
      progressRef.current = concluded;
      setDiagnosis(diagnose(boss, concluded));
      setStage('diagnosis');
      stageRef.current = 'diagnosis';

      void bankXp(concluded.damageDealt).then(setXpEarned);
    },
    [boss, bankXp]
  );

  /**
   * Resolves whatever notes have been collected as one strike.
   *
   * Called when the strike window closes, so a rolled chord is one strike rather
   * than four separate notes — which is the whole reason `matchChordAttempt` gets
   * a chord to look at.
   */
  const flushStrike = useCallback((): void => {
    const notes = pendingRef.current;
    const group = pendingGroupRef.current;
    pendingRef.current = [];
    pendingGroupRef.current = null;

    if (stageRef.current !== 'fighting') return;

    /*
     * A strike belongs to the phase it was collected in, and to no other.
     *
     * The strike timer is armed for 200 ms, so it can fire after the phase clock
     * has already ended the phase and the next one has begun counting off. By
     * then `resolveStrike` would aim these notes at the new phase's opening
     * chord — spending one of its strikes before the player has been shown it.
     *
     * The generation counter makes that impossible: it is bumped at every phase
     * boundary, and a flush carrying a stale generation is dropped rather than
     * misfiled. Notes played a beat late are simply late, which is honest; they
     * are not evidence about a phase that had not started.
     */
    if (group === null && notes.length === 0) return;
    if (pendingGenerationRef.current !== generationRef.current) return;

    const { progress: next, strike } = resolveStrike(boss, progressRef.current, {
      notes: notes.map((n) => n.note),
      onsetsMs: notes.map((n) => n.timeMs),
      comboTier: tierForCombo(comboRef.current),
    });

    progressRef.current = next;
    setProgress(next);
    if (strike !== null) setLastStrike(strike);

    /*
     * A phase whose HP ran out before its clock does not sit and wait.
     *
     * Draining a phase early is the reward for playing it well — a player who
     * lands every chord at a high combo tier breaks it open before the last
     * strike — and leaving them staring at a lane with nothing left to damage
     * would turn that reward into dead time. Deferred by a tick rather than
     * called straight from here, so the strike that cleared the phase commits
     * before the transition begins.
     */
    if (next.activePhaseIndex !== runningPhaseIndexRef.current) {
      setTimeout(() => {
        endPhaseRef.current();
      }, 0);
    }
  }, [boss]);

  /* ---------------------------------------------------------------------- */
  /* Strike collection                                                       */
  /* ---------------------------------------------------------------------- */

  const elapsed = session.elapsedMs;
  useEffect(() => {
    if (timeline === null) return;

    const { bus } = services;

    const unsubscribe = bus.subscribe(({ event }) => {
      if (event.kind !== 'noteOn') return;
      if (stageRef.current !== 'fighting') return;
      if (drillPhaseRef.current !== 'playing') return;

      /*
       * Which onset group is this note aimed at?
       *
       * The nearest group whose onset is within the chord match window. That
       * window is 200 ms rather than the monophonic 180 precisely because a
       * rolled chord is one gesture and its later tones must still be able to
       * claim the group their first tone claimed.
       */
      const now = elapsed();
      let group: number | null = null;
      let best = Number.POSITIVE_INFINITY;

      for (const candidate of timeline.groups) {
        const distance = Math.abs(candidate.timeMs - now);
        if (distance > CHORD_MATCH_WINDOW_MS) continue;
        if (distance < best) {
          best = distance;
          group = candidate.groupIndex;
        }
      }

      // A note aimed at nothing is a ghost. `useDrillSession`'s live scorer has
      // already broken the combo for it; a strike is not assembled from it,
      // because there is no chord it was attempting.
      if (group === null) return;

      // A new group means the previous one is over and must be resolved now,
      // rather than waiting for its timer — otherwise a player running ahead of
      // the clock would have two strikes assembling at once.
      if (pendingGroupRef.current !== null && pendingGroupRef.current !== group) {
        if (strikeTimerRef.current !== null) clearTimeout(strikeTimerRef.current);
        flushStrike();
      }

      pendingGroupRef.current = group;
      pendingGenerationRef.current = generationRef.current;
      pendingRef.current.push({ note: event.note, timeMs: now });

      // Resolve once the window has closed on this group, so every tone of a
      // rolled chord has had its chance to arrive.
      if (strikeTimerRef.current !== null) clearTimeout(strikeTimerRef.current);
      strikeTimerRef.current = setTimeout(flushStrike, CHORD_MATCH_WINDOW_MS);
    });

    return unsubscribe;
  }, [services, timeline, elapsed, flushStrike]);

  /* ---------------------------------------------------------------------- */
  /* Phase completion                                                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Resolves any strike the phase never got to.
   *
   * A phase whose clock runs out with the player silent still has to resolve its
   * remaining strikes, or it would sit at "live" forever with no HP taken and no
   * outcome. Silence is a legitimate answer and produces a diagnosis, not a
   * crash.
   */
  const settleRemainingStrikes = useCallback(
    (playedIndex: number): BattleProgress => {
      let next = progressRef.current;

      /*
       * Only the phase that was actually being played is settled.
       *
       * `progress.activePhaseIndex` has already moved on if that phase cleared
       * early — its HP hit zero before its clock ran out — and settling from
       * there would fire silent strikes into the *next* phase, which the player
       * has not been shown yet and has had no chance to play. That is exactly
       * the bug this guard exists for: a fight where every phase cleared early
       * would arrive at its second phase already spent.
       */
      if (next.activePhaseIndex !== playedIndex) return next;

      const phase = boss.phases[playedIndex];
      if (phase === undefined) return next;

      const taken = next.phases[playedIndex]?.strikesTaken ?? 0;
      for (let i = taken; i < phase.strikes; i += 1) {
        const resolved = resolveStrike(boss, next, { notes: [], onsetsMs: [], comboTier: 0 });
        next = resolved.progress;
        if (next.activePhaseIndex !== playedIndex) break;
      }

      progressRef.current = next;
      setProgress(next);
      return next;
    },
    [boss]
  );

  /*
   * The phase clock, owned here rather than taken from `useDrillSession`.
   *
   * This is the load-bearing decision in this file, and the scope-fence tests
   * are what forced it. `useDrillSession` ends an attempt by calling its own
   * `finish()`, which grades the performance and then writes a mastery cell, a
   * personal-best record, an attempt-log entry and the attempt count. Every one
   * of those is a claim a boss fight must not make: Battle awards XP only.
   *
   * Letting the drill reach `results` and then trying to undo the writes would
   * be both fragile and dishonest — the profile would briefly hold a star the
   * player had not earned. So the phase is stopped *before* that path can run:
   * a timer armed at the same length as the phase, which calls `abandon()`.
   * `abandon` performs the identical teardown minus the grading, which is
   * exactly the half a fight wants.
   *
   * The drill's letter grade is not merely unused, it is unwanted: the fight is
   * scored in damage, and a grade over a boss phase would be a second, competing
   * verdict on the same performance.
   */
  const abandonSession = session.abandon;
  const restartSession = session.restart;

  const endPhase = useCallback((): void => {
    if (stageRef.current !== 'fighting') return;

    if (strikeTimerRef.current !== null) {
      clearTimeout(strikeTimerRef.current);
      strikeTimerRef.current = null;
    }

    // Stops the transport, the recorder and the bus attempt without grading.
    abandonSession();

    flushStrike();
    /*
     * Nothing may survive a phase boundary.
     *
     * `flushStrike` resolves what was collected, but a note that arrived after
     * the phase clock fired — the player finishing a chord a beat late — would
     * still be sitting in the pending buffer, and it would be resolved against
     * the *next* phase's opening chord as a strike the player never aimed there.
     * That is not a rounding error: it spends one of the next phase's strikes
     * before it has been shown, which was making a flawless fight look like a
     * held second phase.
     */
    pendingRef.current = [];
    pendingGroupRef.current = null;
    generationRef.current += 1;

    const settled = settleRemainingStrikes(runningPhaseIndexRef.current);

    if (settled.finished) {
      finishBattle(settled);
      return;
    }

    // A beat between phases, so the demand change is legible rather than the
    // next count-off simply beginning.
    setStage('phaseBreak');
    stageRef.current = 'phaseBreak';

    // The next phase becomes the playing one here, at a real transition, and
    // only here — never by the progress index moving underneath a live attempt.
    setRunningPhaseIndex(settled.activePhaseIndex);

    /*
     * The break only raises a flag; the restart itself happens in an effect.
     *
     * `useDrillSession` reads the timeline it is about to play from a ref that
     * it syncs in an effect. Calling `restart()` from this timer would run
     * before that sync had flushed for the *new* phase, so the drill would
     * faithfully replay the phase that just ended — right notes, wrong phase,
     * and a lane that disagreed with the chord named above it. Waiting for a
     * commit is the only way to know the ref has caught up.
     */
    phaseBreakTimerRef.current = setTimeout(() => {
      pendingRestartRef.current = true;
      setStage('fighting');
      stageRef.current = 'fighting';
    }, phaseBreakMs);
  }, [
    abandonSession,
    flushStrike,
    settleRemainingStrikes,
    finishBattle,
    phaseBreakMs,
  ]);

  /**
   * Starts the next phase, once its timeline has actually committed.
   *
   * Gated on the running phase index matching what the drill session was handed,
   * which is what makes "the ref has caught up" observable rather than assumed.
   */
  useEffect(() => {
    if (!pendingRestartRef.current) return;
    if (stage !== 'fighting') return;

    // Cleared before the call, so a re-render during `restart` cannot start the
    // phase twice.
    pendingRestartRef.current = false;
    void restartSession();
  }, [stage, timeline, restartSession]);

  /**
   * Arms the phase clock when a phase begins counting off.
   *
   * `endPhase` is held in a ref and the effect depends only on the phase index,
   * so the timer is armed exactly once per phase and survives every re-render in
   * between. Depending on `endPhase` itself would re-run this effect whenever any
   * of its own dependencies changed — including the drill phase advancing from
   * `countOff` to `playing` — and the cleanup would cancel the clock that had
   * just been armed. The phase would then never end.
   *
   * The duration is the timeline's own length plus the chord match window plus a
   * short tail, so the final chord's strike can resolve before the phase is
   * settled; without it the last chord of every phase would read as silence.
   *
   * Deliberately shorter than `useDrillSession`'s own finish timer, which adds
   * 600 ms. This must win that race: if `finish()` runs it grades the attempt and
   * writes a mastery star, a personal best and an attempt count, none of which a
   * boss fight may do.
   */
  useEffect(() => {
    endPhaseRef.current = endPhase;
  }, [endPhase]);

  const phaseClockKey = `${runningPhaseIndex}:${stage}`;
  useEffect(() => {
    if (stage !== 'fighting') return;

    const line = timeline;
    if (line === null) return;

    const durationMs = line.totalMs + CHORD_MATCH_WINDOW_MS + PHASE_TAIL_MS;
    const handle = setTimeout(() => {
      endPhaseRef.current();
    }, durationMs);

    return () => {
      clearTimeout(handle);
    };
    // `phaseClockKey` is the identity of "this phase, this run": it changes on a
    // phase transition and on entering or leaving the fight, and at no other
    // time. `timeline` is derived from the phase index, so it moves with it.
     
  }, [phaseClockKey, timeline, stage]);

  /* ---------------------------------------------------------------------- */
  /* Transport                                                               */
  /* ---------------------------------------------------------------------- */

  const startSession = session.start;
  const start = useCallback(async () => {
    setProgress(initialProgress(boss));
    progressRef.current = initialProgress(boss);
    setDiagnosis(null);
    setLastStrike(null);
    setXpEarned(0);
    setRunningPhaseIndex(0);
    setStage('fighting');
    stageRef.current = 'fighting';

    await startSession();
  }, [boss, startSession]);

  const abandon = session.abandon;
  const leave = useCallback((): void => {
    if (stageRef.current === 'diagnosis' || stageRef.current === 'ready') return;

    clearTimers();
    abandon();
    // Damage already dealt still banks. Walking away must not cost the player
    // the XP they had earned before they did.
    finishBattle(progressRef.current);
  }, [abandon, finishBattle, clearTimers]);

  /*
   * Timers must not outlive the screen.
   *
   * `clearTimers` is a stable callback rather than a cleanup that reads the refs
   * directly. Reading a ref inside a cleanup is the hazard `exhaustive-deps`
   * warns about — the value at teardown need not be the value the effect saw —
   * and here it genuinely is not, since both timers are armed from event
   * handlers long after the effect ran.
   *
   * Routing through one function makes that correct rather than merely quiet:
   * unmount, leaving mid-fight and the end of a fight all need exactly the same
   * teardown, and three copies of it is how one of them ends up missing a timer.
   */
  useEffect(() => {
    return clearTimers;
  }, [clearTimers]);

  return {
    boss,
    stage,
    progress,
    phase: currentPhase(boss, progress),
    demandedChord: currentChord(boss, progress),
    heldPercent: heldPercent(boss, progress),
    diagnosis,
    xpEarned,
    lastStrike,
    drillPhase: session.phase,
    countOffBeat: session.countOffBeat,
    heldNotes: session.heldNotes,
    combo: session.live.combo,
    timeline: session.timeline,
    elapsedMs: session.elapsedMs,
    start,
    leave,
  };
}
