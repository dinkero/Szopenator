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

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { clampToPiano } from '../../core/theory/pitch';
import { keyContext, keyName } from '../../core/theory/scale';
import type { TimingGrade } from '../../core/scoring/scoring';
import { useDrillSession } from '../../game/useDrillSession';
import { useGhostReplay } from '../../game/useGhostReplay';
import { useAppVoice } from '../../game/useAppVoice';
import { useProfileStore } from '../../game/profileStore';
import { getServices } from '../../game/services';
import type { DrillInstance } from '../../data/drills';
import { Keyboard } from '../components/Keyboard';
import { NoteLane } from '../components/NoteLane';
import { ComboCounter, CountOff, EvennessRibbon, LiveStats, StemIndicator } from '../components/Hud';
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
  readonly onExit: () => void;
}

export function ScaleRunner({
  instance,
  isDaily = false,
  onExit,
}: ScaleRunnerProps): React.JSX.Element {
  const session = useDrillSession(instance, { isDaily });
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

  const key = keyContext(instance.tonic, 'major');
  const isRunning = session.phase === 'playing' || session.phase === 'countOff';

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

  return (
    <div className="screen scale-runner">
      <header className="drill-header">
        <div>
          <button type="button" className="ghost-button" onClick={onExit}>
            ← Back
          </button>
          <h1>
            {keyName(key)} major · {instance.hand === 'right' ? 'Right hand' : 'Left hand'}
          </h1>
          <div className="dim">
            {instance.subdivision} notes · {instance.bpm} bpm · {instance.octaves} octave
            {instance.octaves > 1 ? 's' : ''}
          </div>
        </div>

        <div className="drill-header-right">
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
          <GhostControls ghost={ghost} drillBpm={instance.bpm} disabled={isRunning} />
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
            />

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
                  <p className="dim">
                    One bar of count-off, then play the scale up and back down. Finger numbers
                    ride on each note.
                  </p>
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
              onRetry={() => {
                void session.retry();
              }}
              onExit={onExit}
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
