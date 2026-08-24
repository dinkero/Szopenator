/**
 * The drill loop: count-off, play, score, archive, award.
 *
 * This is where every layer meets. The sequencing matters, so it is spelled out:
 *
 *  1. `AudioEngine.start()` — must happen inside the click that started the
 *     drill, because browsers only allow an AudioContext to resume from a user
 *     gesture.
 *  2. The metronome schedules the count-off on the *audio* clock and returns the
 *     audio-context time of the first note.
 *  3. That instant, converted to `performance.now()`, becomes time zero for the
 *     input bus. The lane, the scorer and the recorder all measure from it, so
 *     they cannot disagree about where beat one is.
 *  4. Events flow bus -> LiveScorer (juice) and bus -> recorder (archive).
 *  5. On completion, `scoreAttempt` grades the recorded event list. Live
 *     feedback never decides the score.
 *
 * Timing state deliberately lives in refs, not React state. A sixteenth-note run
 * at 120 bpm produces a note every 125 ms; re-rendering the whole screen on each
 * one would drop frames, and the feel rule is that nothing blocks input.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildTimeline,
  scaleExercise,
  type NoteTimeline,
} from '../core/exercise/timeline';
import {
  LiveScorer,
  INITIAL_LIVE_STATE,
  type LiveGhost,
  type LiveHit,
  type LiveState,
} from '../core/scoring/live';
import { coachingMessage, scoreAttempt, type DrillResult } from '../core/scoring/scoring';
import type { MidiEvent } from '../core/scoring/events';
import {
  CLEAN_ATTEMPT_GRADE,
  awardXp,
  difficultyMultiplierForRung,
  gradeAtLeast,
  levelForXp,
  type XpBreakdown,
} from '../core/progression/xp';
import {
  completeDailyChallenge,
  isDailyChallengePending,
} from '../core/progression/streak';
import { recordAttempt, tierForAttempt, isTierUpgrade } from '../core/progression/mastery';
import { emptyCell } from '../core/progression/mastery';
import {
  isPersonalBest,
  withAttemptLogEntry,
  withPracticeDay,
  withRecord,
} from '../core/profile/profile';
import { comboIntensity, tierForCombo } from '../audio/stems';
import { buildChunkTimeline } from '../core/exercise/chunkTimeline';
import type { DrillInstance } from '../data/drills';
import { certifiesMastery, dailyChallenge, rungIndexFor } from '../data/drills';
import { getServices } from './services';
import { computeAttemptAnchor, drillBeatCount } from './timing';
import { flushProfileSave, todayKey, useProfileStore } from './profileStore';

export type DrillPhase = 'idle' | 'countOff' | 'playing' | 'paused' | 'results';

export interface DrillOutcome {
  readonly result: DrillResult;
  readonly xp: XpBreakdown;
  readonly coaching: string;
  readonly isPersonalBest: boolean;
  /** Previous best composite, or `null` if this was the first attempt. */
  readonly previousBest: number | null;
  readonly tierUpgraded: boolean;
  readonly leveledUp: boolean;
  readonly newLevel: number;
  readonly archivedFile: string | null;
  /** True when this attempt advanced the Daily Challenge streak. */
  readonly streakAdvanced: boolean;
  /** Streak length after this attempt, so the card can show what was earned. */
  readonly streakDays: number;
  /**
   * Whether this drill could award a mastery star and a personal best.
   *
   * False for practice-only drills such as the chunk drill. Surfaced on the
   * outcome so the results card can say plainly that the pass was practice
   * rather than silently showing a star section that was never in play — a card
   * that looks identical whether or not the score counted is the kind of quiet
   * dishonesty the mastery grid's `built: false` flags exist to avoid.
   */
  readonly certifiesMastery: boolean;
}

export interface DrillSession {
  readonly phase: DrillPhase;
  readonly timeline: NoteTimeline;
  readonly live: LiveState;
  /** Count-off beat currently sounding, 1-based. 0 when not counting off. */
  readonly countOffBeat: number;
  /** Most recent resolved notes, for hit flashes. Bounded. */
  readonly recentHits: readonly LiveHit[];
  readonly recentGhosts: readonly LiveGhost[];
  readonly outcome: DrillOutcome | null;
  /** Notes currently held down, for the keyboard diagram. */
  readonly heldNotes: readonly number[];

  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  retry: () => Promise<void>;
  /**
   * Runs the drill again without showing the idle overlay.
   *
   * The same teardown as `retry`, minus the trip through `idle` that mounts the
   * "Ready?" prompt — for a practice loop where the player has already decided
   * to go again.
   */
  restart: () => Promise<void>;
  abandon: () => void;
  /** Attempt time in ms; read from a ref, for the animation loop. */
  elapsedMs: () => number;
  /**
   * Attempts started on this drill so far, including `priorAttempts` and every
   * retry. A function, not a value, because it lives in a ref and no render
   * depends on it — the same reason `elapsedMs` is a function.
   */
  attemptCount: () => number;
}

/**
 * How many recent *onsets* to keep for the flash overlay.
 *
 * Counted in onsets rather than notes because the lane's colour map is fed from
 * `recentHits`, and a flat cap of 12 notes means a four-note chord burns four
 * slots — leaving only about three chord positions coloured. Chords break a
 * per-note cap; the thing the player is tracking is positions in the material,
 * and a chord is one position.
 */
const RECENT_ONSET_LIMIT = 12;

/**
 * Trims a hit list to the most recent `RECENT_ONSET_LIMIT` onset groups.
 *
 * Groups are identified by `groupIndex` off the timeline rather than by
 * comparing timestamps: the played onsets of one chord are deliberately *not*
 * equal — their spread is a scored quantity — so time is not a sound key.
 *
 * For monophonic material every note is its own group, so this keeps exactly the
 * last 12 notes and behaves identically to the flat cap it replaces.
 *
 * Exported for test only. The alternative was to prove the chord-starvation fix
 * by mounting a React drill screen, which would test the renderer rather than
 * the arithmetic that was actually wrong.
 */
export function trimToRecentOnsets(
  hits: readonly LiveHit[],
  groupIndexByNote: ReadonlyMap<number, number>
): LiveHit[] {
  const seen: number[] = [];
  // Walked backwards, so "the last 12 groups" is decided by the newest hits.
  for (let i = hits.length - 1; i >= 0; i -= 1) {
    const hit = hits[i];
    if (hit === undefined) continue;
    const group = groupIndexByNote.get(hit.noteIndex) ?? hit.noteIndex;
    if (!seen.includes(group)) {
      seen.push(group);
      if (seen.length > RECENT_ONSET_LIMIT) break;
    }
  }

  const keep = new Set(seen.slice(0, RECENT_ONSET_LIMIT));
  return hits.filter((h) => keep.has(groupIndexByNote.get(h.noteIndex) ?? h.noteIndex));
}

export interface DrillSessionOptions {
  /**
   * True when this attempt is the day's Daily Challenge.
   *
   * The drill instance itself cannot answer this: the daily is an ordinary
   * `DrillInstance` picked by `dailyChallenge`, and the same key/hand/tempo can
   * equally be reached from a quest, the skill tree or the mastery grid.
   * Streak credit therefore has to be told, not inferred.
   */
  readonly isDaily?: boolean;
  /**
   * Attempts the player already made on this drill before this session began.
   *
   * Retrying inside one session is counted by `attemptCountRef`, but a *new*
   * session starts that count at zero — and taking the tempo back-off offer
   * deliberately mounts a fresh session on the easier instance. Without this,
   * that remount would silently restore "first attempt" status and with it the
   * Daily Challenge's clean-first-attempt bonus, which is exactly the farming
   * the counter exists to prevent. The caller that knows the run descends from
   * an earlier attempt says so here.
   */
  readonly priorAttempts?: number;
  /**
   * Overrides the player's count-off preference for this session.
   *
   * A practice loop wants to restart instantly; four beats of clicking between
   * every pass of a two-bar figure is most of the elapsed time. `buildTimeline`
   * already accepts zero — it rejects only negative and non-integer values — so
   * this needed no change below.
   *
   * Left undefined the player's setting wins, which is the right default: this
   * is a per-surface override, not a competing preference.
   */
  readonly countOffBeatsOverride?: number;
  /**
   * Uses this timeline instead of deriving one from the instance.
   *
   * The escape hatch that lets a chord or progression surface reuse the whole
   * drill loop — count-off, live scoring, recording, final grade — without this
   * hook learning what a chord is. `buildChordTimeline` already emits a plain
   * `NoteTimeline`, which is the contract the lane, the live scorer,
   * `scoreAttempt` and the recorder all speak, so nothing downstream can tell
   * which builder ran.
   *
   * The instance still supplies bpm, tonic and the cell it is attributed to, so
   * the caller must hand over a timeline that genuinely matches its instance.
   */
  readonly timelineOverride?: NoteTimeline | null;
  /**
   * When false, this session does not count attempts.
   *
   * A practice loop must not inflate the attempt counter. The counter's job is
   * to decide whether the Daily Challenge's clean-first-attempt bonus is still
   * available, and a Workshop room that ran the loop eleven times would spend
   * that bonus permanently without the player ever having entered the daily.
   *
   * Defaults to true, so the drill screen is unaffected.
   */
  readonly countsAttempts?: boolean;
}

export function useDrillSession(
  instance: DrillInstance,
  options: DrillSessionOptions = {}
): DrillSession {
  const isDaily = options.isDaily ?? false;
  const countsAttempts = options.countsAttempts ?? true;
  const services = getServices();
  const profile = useProfileStore((s) => s.profile);
  const updateProfile = useProfileStore((s) => s.update);

  const [phase, setPhase] = useState<DrillPhase>('idle');
  const [live, setLive] = useState<LiveState>(INITIAL_LIVE_STATE);
  const [countOffBeat, setCountOffBeat] = useState(0);
  const [recentHits, setRecentHits] = useState<readonly LiveHit[]>([]);
  const [recentGhosts, setRecentGhosts] = useState<readonly LiveGhost[]>([]);
  const [outcome, setOutcome] = useState<DrillOutcome | null>(null);
  const [heldNotes, setHeldNotes] = useState<readonly number[]>([]);

  // Derived, not stored: the timeline is a pure function of the drill and the
  // count-off preference, so deriving it avoids a state/effect round trip that
  // would render the screen twice on entry.
  const countOffBeats = options.countOffBeatsOverride ?? profile.settings.countOffBeats;
  const timelineOverride = options.timelineOverride ?? null;

  const timeline = useMemo(
    () => timelineOverride ?? buildTimelineFor(instance, countOffBeats),
    [timelineOverride, instance, countOffBeats]
  );

  /**
   * Note index -> onset group, for the recent-hit cap.
   *
   * Derived from the timeline rather than carried on `LiveHit`, because
   * `LiveHit` is `core/scoring/live`'s shape and widening it would touch the
   * live scorer and every test asserting on its output — for a fact the timeline
   * already holds.
   */
  const groupIndexByNote = useMemo(
    () => new Map(timeline.notes.map((n) => [n.index, n.groupIndex])),
    [timeline]
  );

  const scorerRef = useRef<LiveScorer | null>(null);
  const startWallClockRef = useRef<number | null>(null);
  const pausedAtRef = useRef<number | null>(null);
  const phaseRef = useRef<DrillPhase>('idle');
  const timelineRef = useRef<NoteTimeline>(timeline);
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Attempts started on this screen, counting retries.
   *
   * `retry` deliberately abandons and starts again rather than resuming, so
   * without a counter nothing distinguishes a first run from a fifth. The Daily
   * Challenge bonus is specified as a *clean first attempt* (plan §6), and a
   * bonus that could be farmed by retrying until the grade lands would reward
   * persistence at the keyboard rather than the pass itself.
   *
   * A ref, not state: it must be readable inside the completion callback without
   * being a dependency of it, and nothing renders from it.
   *
   * Seeded from `priorAttempts` so that a session mounted as the continuation of
   * an earlier one — the tempo back-off — cannot hand back a first attempt the
   * player has already spent.
   */
  const attemptCountRef = useRef(options.priorAttempts ?? 0);

  /**
   * Combo tier last announced, so the escalation sound fires on *change* only.
   *
   * Plan §6 puts tiers at 10/25/50/100. Firing `comboTier` on every hit inside a
   * tier would turn a clean run into a continuous noise sweep and drown the
   * per-note hits the player is actually listening to; firing it from a render
   * would re-announce a tier every time React repainted the HUD. A ref compared
   * against `tierForCombo` gives exactly one sound per crossing, in the input
   * handler, on the same tick as the note.
   *
   * `tierForCombo` comes from `audio/stems`, which already owns the thresholds and
   * is tested. Re-deriving them here would let the sound and the stem that arrives
   * with it drift apart, and the whole point of the escalation is that they are
   * the same event.
   */
  const comboTierRef = useRef(0);

  // Refs are synced in an effect, never during render: a discarded concurrent
  // render must not publish state that was never committed.
  useEffect(() => {
    phaseRef.current = phase;
    timelineRef.current = timeline;
  }, [phase, timeline]);

  /**
   * Changes phase, updating the ref immediately.
   *
   * The input handler reads `phaseRef` to decide whether a note should be
   * scored. Waiting for the effect to flush would leave a window in which the
   * first note after the count-off is dropped, so the ref is set here — outside
   * render, where mutating a ref is legitimate.
   */
  const changePhase = useCallback((next: DrillPhase): void => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const elapsedMs = useCallback((): number => {
    const start = startWallClockRef.current;
    if (start === null) return 0;
    if (pausedAtRef.current !== null) return pausedAtRef.current - start;
    return performance.now() - start;
  }, []);

  const attemptCount = useCallback((): number => attemptCountRef.current, []);

  /**
   * Pushes a new combo value into the music, the CSS glow and the SFX.
   *
   * One function for the two places a combo can change — the input handler and the
   * expiry tick — so the tier bookkeeping cannot be right in one and missing in the
   * other. It runs synchronously inside the event that changed the combo, which is
   * the feel rule: audio response on the same tick as the input, and nothing here
   * awaits or schedules.
   *
   * `Sfx` is already gated on `sfxEnabled` (set in `start`) and on
   * `AudioEngine.isStarted()` internally, so both gates are honoured without this
   * call site re-checking them — which also means a session that never started
   * audio makes these calls harmlessly.
   */
  const publishCombo = useCallback(
    (combo: number): void => {
      const { music, sfx } = services;

      music.setCombo(combo);
      setComboIntensityVar(combo);

      const tier = tierForCombo(combo);
      const previous = comboTierRef.current;
      if (tier === previous) return;

      comboTierRef.current = tier;

      /*
       * Climbing fires the escalation; falling fires the break.
       *
       * Both are keyed off the *tier*, not the raw combo, so a miss at combo 7
       * costs nothing audible while a miss at 26 collapses the mix — which is
       * exactly the loss the plan describes, because that miss really did cut a
       * stem. `AdaptiveMusic.setCombo` performs the filtered downsweep across the
       * music bus; `sfx.comboBreak` is the noise gesture layered over it, and the
       * two together are what make the loss physical rather than a number
       * changing.
       */
      if (tier > previous) sfx.comboTier(tier);
      else sfx.comboBreak();
    },
    [services]
  );

  /* ---------------------------------------------------------------------- */
  /* Input handling                                                          */
  /* ---------------------------------------------------------------------- */

  useEffect(() => {
    const { bus, sfx } = services;

    const unsubscribe = bus.subscribe(({ event }) => {
      setHeldNotes(bus.heldNotes());

      const scorer = scorerRef.current;
      if (scorer === null || phaseRef.current !== 'playing') return;

      const update = scorer.handleEvent(event);
      if (update.hits.length === 0 && update.ghosts.length === 0) return;

      setLive(update.state);

      // Audio response on the same tick as the input, per the feel rules.
      for (const hit of update.hits) {
        if (hit.timing === 'miss') sfx.miss();
        else sfx.hit(hit.timing, update.state.combo);
      }
      if (update.ghosts.length > 0) sfx.miss();

      publishCombo(update.state.combo);

      if (update.hits.length > 0) {
        setRecentHits((prev) => trimToRecentOnsets([...prev, ...update.hits], groupIndexByNote));
      }
      if (update.ghosts.length > 0) {
        // Ghosts have no expected note and therefore no group, so they keep the
        // flat cap. A sprayed note is its own event, not part of a chord.
        setRecentGhosts((prev) => [...prev, ...update.ghosts].slice(-RECENT_ONSET_LIMIT));
      }
    });

    return unsubscribe;
  }, [services, publishCombo, groupIndexByNote]);

  /* ---------------------------------------------------------------------- */
  /* Expiry ticking                                                          */
  /* ---------------------------------------------------------------------- */

  useEffect(() => {
    if (phase !== 'playing') return;

    // Notes must turn red the moment they become unplayable, even if the player
    // has stopped playing entirely. Driven by rAF so it costs nothing when the
    // tab is hidden.
    let frame = 0;

    const tick = (): void => {
      const scorer = scorerRef.current;
      if (scorer !== null) {
        const update = scorer.tick(elapsedMs());
        if (update.hits.length > 0) {
          setLive(update.state);
          setRecentHits((prev) => trimToRecentOnsets([...prev, ...update.hits], groupIndexByNote));
          services.sfx.miss();
          // A note timing out breaks the combo just as surely as a wrong one, so
          // it must go through the same path: this is where a run dies when the
          // player simply stops playing, and it deserves the same loss signal.
          publishCombo(update.state.combo);
        }
      }
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [phase, elapsedMs, services, publishCombo, groupIndexByNote]);

  /* ---------------------------------------------------------------------- */
  /* Completion                                                              */
  /* ---------------------------------------------------------------------- */

  const finish = useCallback(async () => {
    const { bus, recorder, music, sfx, metronome } = services;
    const line = timelineRef.current;

    scorerRef.current?.finish();
    recorder.stop();
    bus.endAttempt();
    music.stop();
    metronome.stop();
    setComboIntensityVar(0);
    // Reset silently rather than through `publishCombo`: the run ending is not a
    // combo break, and firing the loss downsweep over the results card would tell
    // the player they had dropped something at the exact moment they finished.
    comboTierRef.current = 0;

    const events: readonly MidiEvent[] = recorder.captured();

    // The final grade always comes from the full event list, never from the
    // live counters, so the card and the archive can never disagree.
    const result = scoreAttempt(line, events, {
      inputLatencyOffsetMs: profile.settings.inputLatencyOffsetMs,
    });

    const day = todayKey();
    const rung = rungIndexFor(instance.subdivision, instance.bpm);

    /*
     * Daily Challenge credit.
     *
     * Two separate questions, deliberately answered differently:
     *
     *  1. **Does the streak advance?** On any *completed* daily attempt, pass or
     *     not. The streak counts days practised, not days performed well. Gating
     *     it on a grade would mean a player having a bad evening loses the streak
     *     they showed up for — and because the daily is generated, a run of
     *     tempos slightly beyond them would end the streak permanently rather
     *     than temporarily. `data/drills` already bounds the daily to the lower
     *     half of the ladder for exactly that reason; refusing credit for a
     *     completed attempt would undo that safeguard. It also matches the tone
     *     rule: failure coaches, it never punishes.
     *
     *  2. **Does the XP bonus pay?** Only on a *clean first* attempt, per plan
     *     §6. "Clean" is `CLEAN_ATTEMPT_GRADE` — grade A, composite ≥ 92 — which
     *     is the existing band for "played it properly" and the same bar silver
     *     mastery uses, so the player is not asked to learn a second private
     *     threshold. S (≥ 97) would make the bonus a near-perfection tax; B
     *     (≥ 84) would pay it for almost anything.
     *
     * "First" is the first attempt of this visit to the screen, including
     * retries and restarts after a pause: `retry` abandons and starts over, so a
     * bonus that survived retries could be farmed by rerunning until the grade
     * landed, which rewards persistence at the keyboard rather than the pass.
     *
     * The bonus is also withheld once the day's challenge is already done, so
     * "Run it again" is practice rather than a second payout.
     */
    const dailyPending = isDaily && isDailyChallengePending(profile.streak, day);
    const earnedDailyBonus =
      dailyPending &&
      attemptCountRef.current <= 1 &&
      gradeAtLeast(result.grade, CLEAN_ATTEMPT_GRADE);

    // Read from the day's challenge rather than hard-coded, so the multiplier
    // the home screen advertises and the one that pays cannot drift apart.
    const dailyChallengeBonus = earnedDailyBonus ? dailyChallenge(day).cleanBonus : 1;

    const xp = awardXp({
      composite: result.composite,
      maxCombo: result.maxCombo,
      // The streak the player brought *into* the attempt. Advancing it below and
      // then multiplying by the new value would pay today's day twice.
      streakDays: profile.streak.current,
      difficultyMultiplier: difficultyMultiplierForRung(rung),
      dailyChallengeBonus,
    });

    // For the results card only; the durable update is applied to the store's
    // own streak below. `completeDailyChallenge` applies decay itself, so decay
    // must not be applied around it.
    const streakUpdate = isDaily ? completeDailyChallenge(profile.streak, day) : null;

    /*
     * Certification: whether this pass may write a star or a personal best.
     *
     * XP, the streak, the practice day, the attempt log and the MIDI archive are
     * unconditional — the player did the work and the history should show it.
     * What is gated is the two *claims about ability*: the mastery star and the
     * personal-best record.
     *
     * A chunk drill is the reason this distinction has to exist. It is five or
     * six notes looped at a deliberately slow tempo, so it grades S almost by
     * construction, and it is attributed to the parent scale's cell on purpose
     * (chunk work is practice *for* the scale, not a separate skill to collect).
     * Left ungated, one easy chunk pass would hand the whole scale a bronze star
     * and a `bestBpm`, which the skill tree reads as "this key is certified" —
     * a lie the player would then be gated on. Worse, `withRecord` would replace
     * the scale's personal best with a 20-note chunk, and `useGhostReplay` keys
     * ghosts off exactly that record: the ghost for a 15-note scale would become
     * a chunk loop. A wrong ghost is worse than no ghost.
     *
     * Read from the drill catalogue rather than by testing `instance.chunk`, so
     * a future practice-only drill declares itself in one place.
     */
    const certifies = certifiesMastery(instance.drillId);

    const previous = profile.records[instance.cellId] ?? null;
    const personalBest = certifies && isPersonalBest(profile, instance.cellId, result.composite);

    const existingCell = profile.cells[instance.cellId] ?? emptyCell(instance.cellId);
    const attemptSummary = {
      grade: result.grade,
      bpm: instance.bpm,
      composite: result.composite,
      evenness: result.evenness.score,
    };

    /*
     * A non-certifying pass still touches the cell, but only with the facts that
     * are true of it: it was practised, today, this many times. `recordAttempt`
     * folds in the tier, the rolling mean and `bestBpm` together, so for a chunk
     * the attempt count and the practice day are taken and the rest of the cell
     * is left exactly as it was.
     *
     * Keeping the attempt count and the day matters: the SRS scheduler ranks
     * cells by staleness, so a player who spends a session drilling a crossing
     * must not be told the next morning that they have neglected that key. What
     * they must not get is a star they did not earn, or a rolling mean inflated
     * by a five-note loop.
     */
    const recorded = recordAttempt(existingCell, attemptSummary, day);
    const updatedCell = certifies
      ? recorded
      : {
          ...existingCell,
          attempts: recorded.attempts,
          lastPracticedDay: recorded.lastPracticedDay,
        };

    const tierUpgraded =
      certifies && isTierUpgrade(existingCell.tier, tierForAttempt(attemptSummary));

    const previousLevel = levelForXp(profile.totalXp);
    const newLevel = levelForXp(profile.totalXp + xp.total);

    // Timestamped once, so the log entry, the personal best and the archive all
    // agree on when this attempt happened. The stats screen pairs attempts with
    // their `.mid` files by timestamp, so a second `new Date()` here would put
    // the two milliseconds apart for no reason.
    const finishedAt = new Date().toISOString();

    // Archived *before* the profile is updated, so a new personal best can
    // record which file it came from. The archive index only carries `drillId`
    // — `scaleRunner`, not the key or the hand — so without the filename on the
    // record there is no reliable way to find a cell's best attempt again, and
    // ghost replay would be guessing. `save` swallows its own errors and
    // resolves to `null`, so this cannot delay or block the results card.
    const archived = await recorder.save(
      {
        drillId: instance.drillId,
        bpm: instance.bpm,
        composite: result.composite,
        grade: result.grade,
        label: instance.label,
      },
      line.totalMs
    );

    updateProfile((current) => {
      let next = {
        ...current,
        totalXp: current.totalXp + xp.total,
        totalAttempts: current.totalAttempts + 1,
        cells: { ...current.cells, [instance.cellId]: updatedCell },
        // Recomputed from `current` rather than reusing `streakUpdate`, because
        // the store is the authority on the streak and this mutator can run
        // against a profile that changed after `finish` began. The function is
        // idempotent per day, so a second daily attempt today is a no-op.
        streak: isDaily ? completeDailyChallenge(current.streak, day).state : current.streak,
      };
      next = withPracticeDay(next, day);
      // Gated: the personal-best record is also what ghost replay loads, so a
      // chunk pass writing here would replay a looped fragment over the scale.
      if (certifies) {
        next = withRecord(next, {
          cellId: instance.cellId,
          bpm: instance.bpm,
          composite: result.composite,
          grade: result.grade,
          evenness: result.evenness.score,
          accuracy: result.accuracy,
          maxCombo: result.maxCombo,
          achievedAt: finishedAt,
          archivedFile: archived?.file ?? null,
        });
      }
      // Every attempt is logged, not just personal bests: the stats charts are
      // about the shape of practice over time, which a best-only record cannot
      // show. The log is capped in `withAttemptLogEntry`.
      next = withAttemptLogEntry(next, {
        at: finishedAt,
        day,
        cellId: instance.cellId,
        bpm: instance.bpm,
        composite: result.composite,
        grade: result.grade,
        evenness: result.evenness.score,
        accuracy: result.accuracy,
        xp: xp.total,
      });
      return next;
    });

    // XP just earned must not sit in a debounce timer.
    await flushProfileSave();

    if (personalBest && previous !== null) sfx.personalBest();
    else if (newLevel > previousLevel) sfx.levelUp();

    setOutcome({
      result,
      xp,
      coaching: coachingMessage(result, instance.bpm),
      isPersonalBest: personalBest,
      previousBest: previous?.composite ?? null,
      tierUpgraded,
      leveledUp: newLevel > previousLevel,
      newLevel,
      archivedFile: archived?.file ?? null,
      streakAdvanced: streakUpdate?.advanced ?? false,
      streakDays: streakUpdate?.state.current ?? profile.streak.current,
      certifiesMastery: certifies,
    });
    changePhase('results');
  }, [services, profile, instance, isDaily, updateProfile, changePhase]);

  /* ---------------------------------------------------------------------- */
  /* Transport                                                               */
  /* ---------------------------------------------------------------------- */

  const start = useCallback(async () => {
    const { audio, metronome, music, sfx, bus, recorder } = services;
    const line = timelineRef.current;

    // Must be awaited inside the user gesture that triggered the start.
    await audio.start();

    // Counted here rather than before the await: if audio fails to boot no
    // attempt happens, and inflating the count would silently deny the daily
    // bonus on the run that does start. Mutating a ref outside render is
    // legitimate; this is an event handler, not a render pass.
    //
    // A practice surface opts out: its loop would otherwise spend the daily
    // clean-first bonus on runs that were never the daily.
    if (countsAttempts) attemptCountRef.current += 1;

    audio.setBpm(instance.bpm);
    audio.setMasterVolume(profile.settings.masterVolume);

    metronome.setEnabled(profile.settings.metronomeEnabled);
    sfx.setEnabled(profile.settings.sfxEnabled);
    music.setEnabled(profile.settings.adaptiveMusicEnabled);

    scorerRef.current = new LiveScorer(line, {
      inputLatencyOffsetMs: profile.settings.inputLatencyOffsetMs,
    });

    setLive(INITIAL_LIVE_STATE);
    setRecentHits([]);
    setRecentGhosts([]);
    setOutcome(null);
    setCountOffBeat(0);
    setComboIntensityVar(0);
    // A fresh run starts at tier zero, so the first crossing of 10 announces
    // itself again. Set directly, not via `publishCombo`, for the same reason as
    // in `finish`: starting is not a break.
    comboTierRef.current = 0;

    recorder.start();
    changePhase('countOff');

    const countOff = metronome.scheduleCountOff({
      beats: line.spec.countOffBeats,
      bpm: instance.bpm,
      onBeat: (beat) => {
        setCountOffBeat(beat);
      },
    });

    // Convert the audio-context instant of beat one into the performance.now()
    // timeline the input bus uses. Both clocks advance in real time, so the
    // difference between "now" on each is a stable offset.
    const anchor = computeAttemptAnchor({
      firstNoteAudioTime: countOff.firstNoteTime,
      audioNow: audio.now(),
      performanceNow: performance.now(),
      firstNoteOffsetMs: line.firstNoteMs,
    });
    const leadMs = anchor.leadMs;

    startWallClockRef.current = anchor.attemptStartMs;
    pausedAtRef.current = null;

    // Time zero is the start of the count-off, which is what the timeline's
    // own offsets are measured from.
    bus.startAttempt(anchor.attemptStartMs);

    // Click through the drill itself, not just the count-off.
    metronome.scheduleBeats(
      countOff.firstNoteTime,
      instance.bpm,
      drillBeatCount(line.totalMs, line.firstNoteMs, line.msPerBeat)
    );

    if (profile.settings.adaptiveMusicEnabled) {
      music.init(instance.tonic);
      audio.startTransport(countOff.firstNoteTime);
      music.start(0);
    }

    window.setTimeout(() => {
      changePhase('playing');
      setCountOffBeat(0);
    }, Math.max(0, leadMs));

    // Schedule completion with a tail so the final note's window can close.
    const totalMs = leadMs + (line.totalMs - line.firstNoteMs) + 600;
    finishTimerRef.current = setTimeout(() => {
      void finish();
    }, Math.max(0, totalMs));
  }, [services, instance, profile.settings, finish, changePhase, countsAttempts]);

  /**
   * Stops everything and clears the attempt state.
   *
   * Split out of `abandon` so that ending an attempt and *announcing* that it
   * ended are separate decisions. `abandon` returns the screen to idle, which is
   * correct when the player has stopped; a restart wants the identical teardown
   * without the idle frame in between, because that frame is what shows the
   * "Ready?" overlay.
   */
  const teardown = useCallback((): void => {
    const { bus, recorder, music, metronome, audio } = services;

    if (finishTimerRef.current !== null) {
      clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }

    recorder.stop();
    bus.endAttempt();
    music.stop();
    metronome.stop();
    audio.stopTransport();
    setComboIntensityVar(0);
    // Stopping is a decision, not a dropped combo. No loss signal.
    comboTierRef.current = 0;

    scorerRef.current = null;
    startWallClockRef.current = null;
    pausedAtRef.current = null;

    setLive(INITIAL_LIVE_STATE);
    setRecentHits([]);
    setRecentGhosts([]);
    setCountOffBeat(0);
  }, [services]);

  const abandon = useCallback(() => {
    teardown();
    changePhase('idle');
  }, [teardown, changePhase]);

  /**
   * Pauses the attempt.
   *
   * Scoring cannot meaningfully resume mid-phrase — the timeline is absolute, so
   * a pause would leave every remaining note late. Pausing therefore stops the
   * clock and offers a retry rather than pretending a resume is possible.
   */
  const pause = useCallback(() => {
    if (phaseRef.current !== 'playing') return;

    pausedAtRef.current = performance.now();
    if (finishTimerRef.current !== null) {
      clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }

    services.music.stop();
    services.metronome.stop();
    services.audio.pauseTransport();
    changePhase('paused');
  }, [services, changePhase]);

  const resume = useCallback(() => {
    // Deliberately restarts: see the note on `pause`.
    if (phaseRef.current !== 'paused') return;
    abandon();
  }, [abandon]);

  /**
   * Abandons the current attempt and runs the drill again from the count-off.
   *
   * The attempt counter is *not* reset: `start` increments it, so the second run
   * of a session reads as the second attempt and no longer qualifies for the
   * Daily Challenge's clean-first-attempt bonus. Retrying remains entirely free
   * otherwise — the streak, the XP and the mastery record are all unaffected.
   */
  const retry = useCallback(async () => {
    abandon();
    await start();
  }, [abandon, start]);

  /**
   * Runs the drill again without passing through idle.
   *
   * `retry` goes through `abandon`, which sets the phase to `idle` — and the
   * drill screen renders its "Ready?" overlay on idle. For a training-room loop
   * that overlay is the whole friction: the player has already decided to go
   * again, and being asked to confirm it every pass is what makes practice feel
   * ceremonial rather than immediate.
   *
   * `start` immediately moves to `countOff`, so tearing down without announcing
   * idle means the phase goes `results` (or `playing`) straight to `countOff` and
   * the overlay never mounts. Everything else — the scorer, the recorder, the
   * bus, the transport — is reset exactly as `abandon` resets it, because it is
   * the same function.
   */
  const restart = useCallback(async () => {
    teardown();
    await start();
  }, [teardown, start]);

  // Tear down cleanly if the screen unmounts mid-attempt.
  useEffect(() => {
    return () => {
      if (finishTimerRef.current !== null) clearTimeout(finishTimerRef.current);
      setComboIntensityVar(0);
    };
  }, []);

  return {
    phase,
    timeline,
    live,
    countOffBeat,
    recentHits,
    recentGhosts,
    outcome,
    heldNotes,
    start,
    pause,
    resume,
    retry,
    restart,
    abandon,
    elapsedMs,
    attemptCount,
  };
}

/**
 * The timeline for an instance: a looped chunk, or a whole scale.
 *
 * The two branches produce the *same type*. `buildChunkTimeline` emits a plain
 * `NoteTimeline` by design, so the lane, the live scorer, `scoreAttempt` and the
 * recorder are identical either way and nothing downstream can tell which branch
 * ran. That is what makes a chunk drill a content change rather than a second
 * pipeline.
 */
function buildTimelineFor(instance: DrillInstance, countOffBeats: number): NoteTimeline {
  const { chunk } = instance;
  if (chunk !== undefined) {
    return buildChunkTimeline(chunk.segment, {
      bpm: instance.bpm,
      subdivision: instance.subdivision,
      repeats: chunk.repeats,
      countOffBeats,
    }).timeline;
  }

  return buildTimeline(
    scaleExercise({
      // Place the scale in a comfortable register around middle C.
      startNote: 60 + instance.tonic,
      hand: instance.hand,
      bpm: instance.bpm,
      subdivision: instance.subdivision,
      // The one line that makes a blues drill playable. `exerciseNotes` already
      // handles every non-major shape correctly — it returns null fingers and no
      // crossings rather than fabricating a fingering the tables do not cover —
      // so nothing below this needs to change.
      scaleType: instance.scaleType,
      octaves: instance.octaves,
      direction: 'upDown',
      countOffBeats,
    })
  );
}

/**
 * Pushes combo intensity into CSS.
 *
 * Written straight to the custom property rather than through React state: it
 * changes on every hit, and re-rendering the tree to move a glow would cost
 * frames the drill cannot spare.
 */
function setComboIntensityVar(combo: number): void {
  document.documentElement.style.setProperty('--combo-intensity', comboIntensity(combo).toFixed(3));
}
