/**
 * The latency calibration wizard (plan §7).
 *
 * Three steps, exactly as the plan specifies:
 *
 *  1. report `AudioContext.baseLatency + outputLatency`,
 *  2. a tap-along test over eight bars of quarter notes,
 *  3. a plain-language verdict.
 *
 * This component is a *shell*. Every number and every sentence of judgement comes
 * from `core/calibration`, which is pure and tested adversarially; nothing here
 * decides whether a measurement is trustworthy. That split is deliberate: a
 * calibration that silently returns a garbage offset would poison every future
 * score and invalidate every stored personal best, so the decision lives where it
 * can be tested without an audio context.
 *
 * The one rule this UI enforces on its own: **an unusable result cannot be
 * stored.** There is no button to accept a measurement the pure layer refused to
 * make, so a player cannot talk themselves into a bad offset by clicking through.
 *
 * Layout deliberately reuses the existing `midi-panel-backdrop` / `midi-panel`
 * modal shell rather than adding new shared CSS, since other Phase 2 work is
 * touching those files in parallel.
 */

import { useState } from 'react';
import { motion } from 'framer-motion';
import {
  MIN_USABLE_TAPS,
  type CalibrationResult,
  type CalibrationVerdict,
} from '../../core/calibration/latency';
import { latencyVerdict } from '../../audio/AudioEngine';
import {
  CALIBRATION_BARS,
  CALIBRATION_BPM,
  useCalibration,
} from '../../game/useCalibration';
import { getServices } from '../../game/services';

export interface CalibrationWizardProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Called only with a measurement the pure layer certified as storable. */
  readonly onApply: (offsetMs: number) => void;
  /** Current stored offset, so the wizard can show what it would replace. */
  readonly currentOffsetMs: number;
  /**
   * Called when the verdict recommends a sound mode. Advice only — the player is
   * never switched without asking.
   */
  readonly onRecommendSoundMode?: (mode: 'hybrid' | 'appVoiced') => void;
}

type Step = 1 | 2 | 3;

export function CalibrationWizard({
  open,
  onClose,
  onApply,
  currentOffsetMs,
  onRecommendSoundMode,
}: CalibrationWizardProps): React.JSX.Element | null {
  const [requestedStep, setRequestedStep] = useState<Step>(1);
  const [outputReport, setOutputReport] = useState<{ totalMs: number; sampleRate: number } | null>(
    null
  );
  const [applied, setApplied] = useState(false);

  // The hook holds the measurement; nothing is written to the profile until the
  // player presses Apply.
  const session = useCalibration();

  const measureOutput = async (): Promise<void> => {
    const { audio } = getServices();
    // Awaited inside the click, because a context may only resume from a gesture.
    await audio.start();
    const report = audio.latency();
    setOutputReport({ totalMs: report.totalMs, sampleRate: report.sampleRate });
  };

  /**
   * Closes the wizard, stopping anything still sounding.
   *
   * An event handler rather than a cleanup effect, so the click cannot keep
   * playing behind the settings screen and the next open starts at step 1 rather
   * than on a stale verdict.
   */
  const handleClose = (): void => {
    session.cancel();
    setRequestedStep(1);
    setApplied(false);
    onClose();
  };

  if (!open) return null;

  // Derived, not stored in an effect. A finished test *is* step 3, so deriving it
  // avoids a setState-in-effect cascade and cannot fall out of sync with the
  // measurement it is describing.
  const step: Step = session.phase === 'done' ? 3 : requestedStep;

  const testRunning = session.phase === 'counting' || session.phase === 'tapping';

  return (
    <motion.div
      className="midi-panel-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={() => {
        // A stray click must not abandon a run mid-measurement.
        if (!testRunning) handleClose();
      }}
    >
      <motion.div
        className="midi-panel panel"
        initial={{ y: 24, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 24, opacity: 0 }}
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <header className="panel-header">
          <h2>Latency calibration · step {step} of 3</h2>
          <button type="button" onClick={handleClose} disabled={testRunning}>
            Close
          </button>
        </header>

        {step === 1 && (
          <StepOne
            report={outputReport}
            onMeasure={() => {
              void measureOutput();
            }}
            onNext={() => {
              setRequestedStep(2);
            }}
          />
        )}

        {step === 2 && (
          <StepTwo
            phase={session.phase}
            countInBeat={session.countInBeat}
            tapCount={session.tapCount}
            progress={session.progress}
            onStart={() => {
              void session.start();
            }}
            onCancel={() => {
              session.cancel();
            }}
          />
        )}

        {step === 3 && (
          <StepThree
            result={session.result}
            verdict={session.verdict}
            currentOffsetMs={currentOffsetMs}
            applied={applied}
            onApply={() => {
              const offset = session.result?.offsetMs;
              // Belt and braces: the button is not rendered without a storable
              // result, and this guard means a future refactor cannot make it so.
              if (offset === undefined || offset === null) return;
              if (session.verdict?.canStore !== true) return;

              onApply(Math.round(offset));
              onRecommendSoundMode?.(session.verdict.recommended);
              setApplied(true);
            }}
            onRetry={() => {
              session.reset();
              setApplied(false);
              setRequestedStep(2);
            }}
            onDone={handleClose}
          />
        )}
      </motion.div>
    </motion.div>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 1 — output latency                                                    */
/* -------------------------------------------------------------------------- */

function StepOne({
  report,
  onMeasure,
  onNext,
}: {
  report: { totalMs: number; sampleRate: number } | null;
  onMeasure: () => void;
  onNext: () => void;
}): React.JSX.Element {
  return (
    <section className="midi-section">
      <h3>What your audio output costs</h3>
      <p className="dim">
        This is the delay between Szopenator deciding to make a sound and you hearing it. The
        browser reports it directly, so no playing is needed yet.
      </p>

      {report === null ? (
        <button type="button" className="primary" onClick={onMeasure}>
          Measure output latency
        </button>
      ) : (
        <>
          <div className="midi-status mono">
            {report.totalMs.toFixed(1)} ms at {report.sampleRate} Hz
          </div>
          <p className="dim">{latencyVerdict(report.totalMs)}</p>
          <p className="dim">
            {/* Honest about what this figure does and does not cover. */}
            That is the output half only. Your piano&apos;s USB input adds its own delay, which
            no browser can report — that is what the tap test measures next.
          </p>
        </>
      )}

      <div className="button-row">
        <button type="button" className="primary" onClick={onNext}>
          {report === null ? 'Skip to the tap test' : 'Next: tap test'}
        </button>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 2 — tap-along test                                                    */
/* -------------------------------------------------------------------------- */

function StepTwo({
  phase,
  countInBeat,
  tapCount,
  progress,
  onStart,
  onCancel,
}: {
  phase: string;
  countInBeat: number;
  tapCount: number;
  progress: number;
  onStart: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const running = phase === 'counting' || phase === 'tapping';

  return (
    <section className="midi-section">
      <h3>Play along with the click</h3>
      <p className="dim">
        One bar counts you in, then play any single note on every click for {CALIBRATION_BARS}{' '}
        bars at {CALIBRATION_BPM} bpm. Which note does not matter. Play it the way you normally
        would — do not try to compensate for any delay you can hear, because measuring that
        delay is the whole point.
      </p>

      {!running && (
        <button type="button" className="primary" onClick={onStart}>
          Start the tap test
        </button>
      )}

      {running && (
        <>
          <div className="midi-status">
            {phase === 'counting'
              ? `Counting in… ${countInBeat > 0 ? countInBeat : ''}`
              : 'Keep tapping with the click'}
          </div>

          {/* Reuses the XP bar's geometry rather than adding new shared CSS. */}
          <div className="xp-bar">
            <div className="xp-bar-fill" style={{ width: `${progress * 100}%` }} />
          </div>

          <div className="dim mono">
            {tapCount} tap{tapCount === 1 ? '' : 's'} registered
          </div>

          {phase === 'tapping' && tapCount === 0 && (
            <p className="dim">
              Nothing arriving yet — check your piano is connected, or use the on-screen keys.
            </p>
          )}

          <button type="button" onClick={onCancel}>
            Stop
          </button>
        </>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 3 — verdict                                                           */
/* -------------------------------------------------------------------------- */

function StepThree({
  result,
  verdict,
  currentOffsetMs,
  applied,
  onApply,
  onRetry,
  onDone,
}: {
  result: CalibrationResult | null;
  verdict: CalibrationVerdict | null;
  currentOffsetMs: number;
  applied: boolean;
  onApply: () => void;
  onRetry: () => void;
  onDone: () => void;
}): React.JSX.Element {
  if (result === null || verdict === null) {
    return (
      <section className="midi-section">
        <h3>Nothing measured yet</h3>
        <p className="dim">Run the tap test and the verdict appears here.</p>
        <button type="button" onClick={onRetry}>
          Back to the test
        </button>
      </section>
    );
  }

  const storable = verdict.canStore && result.offsetMs !== null;

  return (
    <section className="midi-section">
      <h3>{verdict.headline}</h3>
      <p>{verdict.detail}</p>

      <div className="dim mono">
        {result.usedTapCount} of {result.taps.length} taps counted
        {result.rejectedTapCount > 0 && ` · ${result.rejectedTapCount} set aside as stray`}
        {result.missedClickCount > 0 && ` · ${result.missedClickCount} clicks not played`}
        {result.usedTapCount > 0 && ` · spread ±${result.madMs.toFixed(0)} ms`}
        {` · confidence ${result.confidence}`}
      </div>

      {result.confidence === 'fair' && storable && (
        <p className="dim">
          {/* Say so rather than presenting a hedge as a certainty. */}
          Fewer clean taps than ideal — {MIN_USABLE_TAPS} or more makes this figure solid. It is
          usable, but another run would be worth a minute.
        </p>
      )}

      {/* `storable` already narrows `offsetMs` to a number. */}
      {storable && (
        <div className="dim mono">
          Offset {currentOffsetMs} ms → {Math.round(result.offsetMs)} ms
        </div>
      )}

      {applied ? (
        <>
          <div className="notice">
            Saved. Scoring now uses {currentOffsetMs} ms, and your next attempt is graded on it.
          </div>
          <p className="dim">
            {/* The consequence, stated plainly. */}
            Personal bests set before this calibration were graded on the old figure, so treat a
            close comparison with a pinch of salt.
          </p>
          <button type="button" className="primary" onClick={onDone}>
            Done
          </button>
        </>
      ) : (
        <div className="button-row">
          {/* No "apply anyway" path: an unusable result has no button at all. */}
          {storable && (
            <button type="button" className="primary" onClick={onApply}>
              Use this offset
            </button>
          )}
          <button type="button" onClick={onRetry}>
            {storable ? 'Run it again' : 'Try the test again'}
          </button>
          {!storable && (
            <button type="button" onClick={onDone}>
              Leave it as it is
            </button>
          )}
        </div>
      )}
    </section>
  );
}
