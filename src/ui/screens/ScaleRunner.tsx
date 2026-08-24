/**
 * Scale Runner — the Phase 1 drill.
 *
 * Falling-note lane above an 88-key diagram, prescribed finger numbers on each
 * block, count-off, live combo and evenness HUD, adaptive music, pause/retry,
 * and a results card.
 *
 * The lane is deliberately cropped to the notes the exercise actually uses plus
 * a little margin. Showing all 88 keys during a one-octave drill would make each
 * note block four pixels wide and the finger numbers unreadable.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { clampToPiano } from '../../core/theory/pitch';
import { keyContext, keyLabel } from '../../core/theory/scale';
import type { TimingGrade } from '../../core/scoring/scoring';
import { useDrillSession } from '../../game/useDrillSession';
import { useGhostReplay } from '../../game/useGhostReplay';
import { useAppVoice } from '../../game/useAppVoice';
import { useProfileStore } from '../../game/profileStore';
import { getServices } from '../../game/services';
import {
  hasPrescribedFingering,
  suggestTempoBackOff,
  type DrillInstance,
} from '../../data/drills';
import { Keyboard } from '../components/Keyboard';
import { NoteLane } from '../components/NoteLane';
import {
  ComboCounter,
  CountOff,
  EvennessRibbon,
  Judgement,
  LiveStats,
  StemIndicator,
} from '../components/Hud';
import { ResultsCard } from '../components/ResultsCard';
import { GhostControls } from '../components/GhostControls';
import { PersonalBestCelebration } from '../components/PersonalBestCelebration';
import { MidiControls } from '../components/MidiPanel';

export interface ScaleRunnerProps {
  readonly instance: DrillInstance;
  /**
   * True when this run is the day's Daily Challenge, so completing it advances
   * the streak and a clean first attempt pays the bonus.
   *
   * Passed explicitly rather than derived from the instance: the daily is an
   * ordinary drill instance, and the identical key/hand/tempo can also be
   * reached from a quest, the skill tree or the mastery grid. Defaulted to
   * `false` so any caller that has no notion of the daily — a future practice
   * mode, a test — cannot accidentally award streak credit.
   */
  readonly isDaily?: boolean;
  /**
   * Swaps the drill this screen is running, for the tempo back-off offer.
   *
   * The instance is owned by the caller's screen state and `useDrillSession` is
   * keyed to it, so the change has to be lifted rather than held here: a local
   * override would leave the owner still believing the player is at the old
   * tempo, and every other consumer of `instance` on this screen — the header,
   * the ghost's cell id, the keyboard range — would have to be re-plumbed
   * through it. Optional, so a caller that does not own an instance simply gets
   * no offer instead of a button that cannot work.
   *
   * `attemptsSoFar` is handed back with it so the caller can seed the next
   * session's `priorAttempts` without having to know how the counter works.
   */
  readonly onChangeInstance?: (instance: DrillInstance, attemptsSoFar: number) => void;
  /**
   * Attempts already spent on this drill before this screen mounted.
   *
   * Non-zero only when the screen was re-mounted as the continuation of an
   * earlier run — currently only the tempo back-off. Forwarded straight into the
   * session so the clean-first-attempt bonus cannot be reset by descending the
   * ladder.
   */
  readonly priorAttempts?: number;
  /**
   * Runs the drill immediately on mount instead of waiting for the Start button.
   *
   * Set only when this mount continues an earlier run — again, only the tempo
   * back-off. Taking the offer is a deliberate "run it again, slower", so landing
   * the player on a fresh Ready prompt would make one decision cost two clicks
   * and read as if the offer had not been taken.
   *
   * This does not violate the rule that `AudioEngine.start()` is awaited inside a
   * user gesture. The offer can only exist after a *completed* attempt, which
   * means the context was already created inside the click that began that
   * attempt; `start()` is idempotent and only resumes here.
   */
  readonly autoStart?: boolean;
  readonly onExit: () => void;
}

export function ScaleRunner({
  instance,
  isDaily = false,
  onChangeInstance,
  priorAttempts = 0,
  autoStart = false,
  onExit,
}: ScaleRunnerProps): React.JSX.Element {
  const session = useDrillSession(instance, { isDaily, priorAttempts });
  const services = getServices();
  const soundMode = useProfileStore((s) => s.profile.settings.soundMode);
  const [showKeyboardHints, setShowKeyboardHints] = useState(true);

  // The dismissed celebration is tracked by *which* outcome it belonged to, not
  // by a boolean plus a reset effect. A boolean would need an effect to clear it
  // on the next attempt, and a setState in an effect body causes exactly the
  // cascading render the drill cannot spare.
  const [dismissedOutcome, setDismissedOutcome] = useState<object | null>(null);

  // The ghost is aligned to this drill's first note rather than to time zero,
  // because the count-off length is a setting and the two attempts need not
  // share an origin.
  const ghost = useGhostReplay(instance.cellId, session.timeline.firstNoteMs);

  // Voices the player's notes only when they have opted into app-voiced mode.
  // In hybrid — the default — this does nothing at all and the piano's own sound
  // remains the zero-latency path.
  useAppVoice({ soundMode });

  // The computer keyboard is the primary input on the development Mac, so it is
  // attached for the whole screen rather than only while playing.
  useEffect(() => {
    services.keyboard.attach();
    return () => {
      services.keyboard.detach();
    };
  }, [services]);

  /*
   * Auto-start, for a mount that continues an earlier run.
   *
   * Guarded by a ref rather than by the phase, because the phase returns to
   * `idle` on abandon and pause: keying off it would silently re-arm the drill
   * every time the player stopped. The ref fires once per mount, and taking the
   * offer produces a new mount, which is the only event that should re-arm it.
   */
  const autoStartedRef = useRef(false);
  const startSession = session.start;
  useEffect(() => {
    if (!autoStart || autoStartedRef.current) return;
    autoStartedRef.current = true;
    void startSession();
  }, [autoStart, startSession]);

  // Crop the lane and diagram to the exercise's range plus a margin, so blocks
  // stay wide enough to carry a finger number.
  const range = useMemo(() => {
    const notes = session.timeline.notes.map((n) => n.note);
    const low = notes.length > 0 ? Math.min(...notes) : 60;
    const high = notes.length > 0 ? Math.max(...notes) : 72;
    return {
      from: clampToPiano(low - 5),
      to: clampToPiano(high + 5),
    };
  }, [session.timeline]);

  // Timeline index -> resolved grade, for colouring struck blocks in the lane.
  const resolved = useMemo(() => {
    const map = new Map<number, TimingGrade>();
    for (const hit of session.recentHits) map.set(hit.noteIndex, hit.timing);
    return map;
  }, [session.recentHits]);

  /*
   * The judgement, taken from the newest resolved note.
   *
   * Read off `recentHits` rather than pushed through a separate channel, because
   * that list is already the session's own record of what just resolved — a
   * parallel "last judgement" state would be a second source of truth for the
   * same fact, and the two would disagree the first time a note resolved during
   * a render that React discarded.
   *
   * `noteIndex` is the sequence: it is dense and 0-based per timeline, so it
   * changes on every resolved note even when two consecutive notes grade the
   * same, which is exactly what makes the punch-in fire twice rather than sit
   * still. It is not a wall clock and does not need to be — the only question
   * being asked is "is this a different note from the last one".
   */
  const judgement = session.recentHits.at(-1) ?? null;

  const scaleNotes = useMemo(
    () => session.timeline.notes.map((n) => n.note),
    [session.timeline]
  );

  // The next note the player owes, highlighted on the diagram.
  const targetNotes = useMemo(() => {
    if (session.phase !== 'playing') return [];
    const next = session.timeline.notes.find((n) => !resolved.has(n.index));
    return next === undefined ? [] : [next.note];
  }, [session.phase, session.timeline, resolved]);

  /*
   * The key context, built from the drill's own scale type.
   *
   * This is what makes a blues drill spell its accidentals with flats everywhere
   * on this screen — the header, the keyboard labels, the results card — because
   * `spellingForKey` forces flats for blues regardless of tonic. Hard-coding
   * `'major'` here, as this line previously did, would have printed `A#` on a Bb
   * blues drill and silently contradicted the label above it.
   */
  const key = keyContext(instance.tonic, instance.scaleType);

  /*
   * Whether this drill has a prescribed fingering.
   *
   * `core/fingering` covers the 12 major scales and nothing else, so a blues
   * timeline carries null fingers and no crossings by design. The screen has to
   * say so rather than leave the player looking at note blocks with no numbers on
   * them and wondering what broke — hard rule 4 forbids inventing a fingering as
   * firmly as it forbids claiming to detect one.
   */
  const fingered = hasPrescribedFingering(instance.drillId);

  const isRunning = session.phase === 'playing' || session.phase === 'countOff';

  // Set only on a chunk drill, and the one thing that makes this screen render as
  // one. Everything else — the lane, the HUD, the scorer — is identical, because
  // a chunk timeline is an ordinary `NoteTimeline`.
  const { chunk } = instance;

  // A ghost sounding under a live attempt would be indistinguishable from the
  // metronome and would make the player's own timing impossible to hear. The
  // ghost *blocks* stay visible; only the audio stops.
  const stopGhost = ghost.stop;
  useEffect(() => {
    if (isRunning) stopGhost();
  }, [isRunning, stopGhost]);

  // Derived, so a new attempt automatically gets a new celebration: each outcome
  // is a fresh object, so one that has not been dismissed cannot match.
  //
  // Gated on beating a *previous* best, matching the fanfare in `useDrillSession`
  // — which deliberately stays silent on a first run. A full-screen takeover with
  // no sound behind it would read as a glitch, and a first pass is a benchmark
  // being set rather than a record being broken.
  const outcome = session.outcome;
  const showCelebration =
    session.phase === 'results' &&
    outcome?.isPersonalBest === true &&
    outcome.previousBest !== null &&
    dismissedOutcome !== outcome;

  const dismissCelebration = useCallback(() => {
    setDismissedOutcome(outcome);
  }, [outcome]);

  /*
   * The tempo back-off offer.
   *
   * `suggestTempoBackOff` is pure and total — it returns `null` at or above a C,
   * at the bottom of the ladder, and for an off-ladder tempo — so it is safe to
   * call on every finished outcome and needs no phase guard of its own. The
   * `DrillResult` satisfies `BackOffInput` structurally, crossing hits included,
   * which is what lets the message name a shaky crossing.
   *
   * Held as `null` while there is no outcome so the card's own both-props gate
   * keeps the offer inert rather than rendering a button with nothing behind it.
   *
   * Withheld for a chunk drill. A chunk is already pitched two rungs below the
   * player's best scale tempo *because* that is where a crossing can be fixed, so
   * offering to slow it further is advice the drill has already taken — and the
   * back-off's own coaching line tells the player to nail the crossing, which is
   * precisely what they are doing.
   */
  const backOff = useMemo(
    () =>
      outcome === null || instance.chunk !== undefined
        ? null
        : suggestTempoBackOff(instance, outcome.result),
    [outcome, instance]
  );

  /**
   * Takes the offer.
   *
   * Handing the easier instance *up* rather than storing it here keeps one source
   * of truth for the active drill: the owner replaces its screen state, this
   * screen re-mounts on the new instance, and the finished session is torn down
   * instead of lingering in `results` behind a timeline it no longer matches.
   *
   * `session.attemptCount()` travels with it, which is the whole Daily Challenge
   * question. Two things are decided here, deliberately differently:
   *
   *  - **Streak credit survives.** The backed-off run is still a daily attempt —
   *    `isDaily` is passed through unchanged by the owner — because the streak
   *    counts days the player showed up for, not tempos they conquered. Backing
   *    off is the response the curriculum actually prescribes ("back up and
   *    review the slower tempos"), so a design that quietly withdrew streak
   *    credit for following that advice would punish the correct choice. In
   *    practice the first attempt has already advanced the streak anyway; what
   *    matters is that taking the offer never *costs* it.
   *  - **The clean-first-attempt bonus does not survive.** It is specified for a
   *    clean *first* attempt, and the attempt counter exists so the bonus cannot
   *    be farmed by rerunning until the grade lands. Dropping a rung makes the
   *    drill easier, so a bonus that reset on back-off would be strictly better
   *    farming than plain retrying. Carrying the count forward closes that, and
   *    `isDailyChallengePending` independently withholds it once the day is
   *    already complete.
   */
  const attemptCount = session.attemptCount;
  const takeBackOff = useCallback(
    (easier: DrillInstance) => {
      onChangeInstance?.(easier, attemptCount());
    },
    [onChangeInstance, attemptCount]
  );

  return (
    <div className="screen scale-runner">
      <header className="drill-header">
        <div>
          <button type="button" className="ghost-button" onClick={onExit}>
            ← Back
          </button>
          <h1>
            {keyLabel(key)} · {instance.hand === 'right' ? 'Right hand' : 'Left hand'}
          </h1>
          {/* A chunk is not an octave of anything, so it reports what it actually
              is: the crossing, the move, and how many times round. */}
          {chunk === undefined ? (
            <div className="dim">
              {instance.subdivision} notes · {instance.bpm} bpm · {instance.octaves} octave
              {instance.octaves > 1 ? 's' : ''}
            </div>
          ) : (
            <div className="dim">
              {chunk.segment.kind === 'thumbUnder' ? 'Thumb under' : 'Finger over'} on degree{' '}
              {chunk.degree} · {instance.bpm} bpm · {chunk.repeats} times round
            </div>
          )}
        </div>

        <div className="drill-header-right">
          {/* Says plainly that this one is practice. The results card repeats it,
              but the player deserves to know before they play, not after. */}
          {chunk !== undefined && <span className="card-tag">Practice · no star at stake</span>}
          {/* States plainly that this run counts, and never threatens: the
              streak is what is being built here, not what is at risk. It is
              also the only place the player can see that the drill they entered
              from the Daily Challenge card is still the daily. */}
          {isDaily && (
            <span className="card-tag tag-urgent">Daily Challenge · builds your streak</span>
          )}
          <MidiControls />
          {session.phase === 'playing' && (
            <button type="button" onClick={session.pause}>
              Pause
            </button>
          )}
        </div>
      </header>

      <div className="drill-stage">
        <aside className="drill-hud">
          <ComboCounter combo={session.live.combo} maxCombo={session.live.maxCombo} />
          <StemIndicator combo={session.live.combo} />
          <LiveStats live={session.live} totalNotes={session.timeline.notes.length} />
          {/* No ghost panel on a chunk drill. Ghosts are loaded from the cell's
              personal-best record, and a chunk never writes one — so the ghost
              here would be the *parent scale's* best replayed over a five-note
              loop. A ghost of the wrong performance is worse than no ghost. */}
          {chunk === undefined && (
            <GhostControls ghost={ghost} drillBpm={instance.bpm} disabled={isRunning} />
          )}
        </aside>

        <div className="lane-column">
          <div className="lane-frame">
            <NoteLane
              timeline={session.timeline}
              elapsedMs={session.elapsedMs}
              resolved={resolved}
              fromNote={range.from}
              toNote={range.to}
              active={isRunning}
              ghost={ghost.visible ? ghost.attempt : null}
              combo={session.live.combo}
            />

            {/* Punched in over the lane, above the judgement line rather than
                on it — text sitting on the line would hide the next note
                arriving, which is the worst possible place to put a compliment.
                Only while playing: a judgement left standing over the results
                overlay is stale information about a finished attempt. */}
            {session.phase === 'playing' && judgement !== null && (
              <Judgement
                grade={judgement.timing}
                deltaMs={judgement.deltaMs}
                sequence={judgement.noteIndex}
              />
            )}

            <AnimatePresence>
              {session.phase === 'countOff' && (
                <CountOff
                  beat={session.countOffBeat}
                  totalBeats={session.timeline.spec.countOffBeats}
                />
              )}
            </AnimatePresence>

            {session.phase === 'idle' && (
              <div className="lane-overlay">
                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="start-prompt"
                >
                  <h2>Ready?</h2>
                  {chunk === undefined ? (
                    fingered ? (
                      <p className="dim">
                        One bar of count-off, then play the scale up and back down. Finger numbers
                        ride on each note.
                      </p>
                    ) : (
                      /* Stated up front rather than left as a blank. There is no
                         standard fingering for this shape to prescribe, and
                         inventing one would be exactly the overclaim hard rule 4
                         forbids — the honest framing is that the shape is the
                         thing being learned. */
                      <p className="dim">
                        One bar of count-off, then play the scale up and back down. No finger
                        numbers on this one — there is no standard fingering for it, so use whatever
                        gets you through cleanly and keep the touch even.
                      </p>
                    )
                  ) : (
                    <>
                      {/* Describes the prescribed move. Never claims the app can
                          see which finger made it — MIDI carries pitch and
                          velocity, and nothing else. */}
                      <p className="dim">{chunk.coaching}</p>
                      <p className="dim">
                        One bar of count-off, then this short run {chunk.repeats} times without
                        stopping. The pulse carries straight through the turnaround, so a hesitation
                        before starting again shows up in your evenness — that hesitation is the
                        thing being trained out.
                      </p>
                    </>
                  )}
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      void session.start();
                    }}
                  >
                    Start
                  </button>
                </motion.div>
              </div>
            )}

            {session.phase === 'paused' && (
              <div className="lane-overlay">
                <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="start-prompt">
                  <h2>Paused</h2>
                  {/* Honest about why resume restarts: the timeline is absolute,
                      so a mid-phrase resume would mark every remaining note late. */}
                  <p className="dim">
                    Timing is measured from the count-off, so picking up mid-phrase would score
                    every remaining note late. This one starts fresh.
                  </p>
                  <div className="button-row">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        void session.retry();
                      }}
                    >
                      Run it again
                    </button>
                    <button type="button" onClick={onExit}>
                      Leave
                    </button>
                  </div>
                </motion.div>
              </div>
            )}
          </div>

          <Keyboard
            fromNote={range.from}
            toNote={range.to}
            heldNotes={session.heldNotes}
            targetNotes={targetNotes}
            scaleNotes={scaleNotes}
            spelling={key.spelling}
            showLabels
            height={104}
            onPress={(note) => {
              services.keyboard.pressNote(note);
            }}
            onRelease={(note) => {
              services.keyboard.releaseNoteFromMouse(note);
            }}
          />

          <EvennessRibbon velocities={session.live.velocities} />

          {showKeyboardHints && (
            <div className="keyboard-hint dim">
              No piano attached? Play with{' '}
              <kbd>Z</kbd> <kbd>X</kbd> <kbd>C</kbd> <kbd>V</kbd> <kbd>B</kbd> <kbd>N</kbd>{' '}
              <kbd>M</kbd> and <kbd>Q</kbd>–<kbd>I</kbd> for the octave above,{' '}
              <kbd>space</kbd> for sustain, <kbd>−</kbd>/<kbd>=</kbd> to shift octave.
              <button
                type="button"
                className="ghost-button"
                onClick={() => {
                  setShowKeyboardHints(false);
                }}
              >
                Hide
              </button>
            </div>
          )}
        </div>
      </div>

      <AnimatePresence>
        {session.phase === 'results' && session.outcome !== null && (
          <div className="results-backdrop">
            <ResultsCard
              outcome={session.outcome}
              bpm={instance.bpm}
              hasPrescribedFingering={fingered}
              onRetry={() => {
                void session.retry();
              }}
              onExit={onExit}
              backOff={backOff}
              {...(onChangeInstance !== undefined ? { onBackOff: takeBackOff } : {})}
            />
          </div>
        )}
      </AnimatePresence>

      {/* Above the results card, and always dismissable: click, any key, or a
          short timer. */}
      <AnimatePresence>
        {showCelebration && (
          <PersonalBestCelebration
            composite={outcome.result.composite}
            previousBest={outcome.previousBest}
            grade={outcome.result.grade}
            bpm={instance.bpm}
            onDismiss={dismissCelebration}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
