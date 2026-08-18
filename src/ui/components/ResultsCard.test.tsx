/**
 * @vitest-environment jsdom
 */

/**
 * Results card, with the automatic tempo back-off offer.
 *
 * The decision itself is covered exhaustively in `data/drills.test.ts`. What is
 * asserted here is the part only the component can get wrong: that the offer is
 * completely inert unless both halves of the optional API are supplied, that
 * taking it hands back the *easier* instance rather than the one just played,
 * and that the copy coaches instead of shaming.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { buildTimeline, scaleExercise } from '../../core/exercise/timeline';
import { noteOn } from '../../core/scoring/events';
import { scoreAttempt } from '../../core/scoring/scoring';
import { awardXp } from '../../core/progression/xp';
import { makeInstance, suggestTempoBackOff, type DrillInstance } from '../../data/drills';
import type { DrillOutcome } from '../../game/useDrillSession';
import { ResultsCard } from './ResultsCard';

afterEach(() => {
  cleanup();
});

const INSTANCE = makeInstance({ tonic: 0, hand: 'right', bpm: 90, subdivision: 'quarter' });

/**
 * A real graded outcome, not a hand-written literal: the card must survive the
 * shapes the scorer actually produces.
 *
 * `quality` 1 plays every note on the beat; 0 plays nothing, which grades D.
 */
function makeOutcome(quality: 'clean' | 'weak'): DrillOutcome {
  const timeline = buildTimeline(
    scaleExercise({ startNote: 60, hand: 'right', bpm: 90, subdivision: 'quarter' })
  );
  const events =
    quality === 'clean'
      ? timeline.notes.map((n) => noteOn(n.note, n.timeMs, 80))
      : timeline.notes.slice(0, 2).map((n) => noteOn(n.note, n.timeMs + 160, 40));

  const result = scoreAttempt(timeline, events);

  return {
    result,
    xp: awardXp({
      composite: result.composite,
      maxCombo: result.maxCombo,
      streakDays: 1,
      difficultyMultiplier: 1,
    }),
    coaching: 'Take it slower and let every note land clean.',
    isPersonalBest: false,
    previousBest: null,
    tierUpgraded: false,
    leveledUp: false,
    newLevel: 1,
    archivedFile: null,
    // Not a Daily Challenge run, so nothing advanced. The streak still carries
    // the value awardXp was given above, since the card shows what the player
    // brought into the attempt.
    streakAdvanced: false,
    streakDays: 1,
    // A Scale Runner attempt, which is the certifying kind.
    certifiesMastery: true,
  };
}

function renderCard(
  props: {
    outcome?: DrillOutcome;
    backOff?: ReturnType<typeof suggestTempoBackOff>;
    onBackOff?: (instance: DrillInstance) => void;
  } = {}
) {
  const outcome = props.outcome ?? makeOutcome('weak');
  // Spread conditionally so "prop omitted entirely" stays distinguishable from
  // "prop passed as undefined" under exactOptionalPropertyTypes.
  render(
    <ResultsCard
      outcome={outcome}
      bpm={INSTANCE.bpm}
      onRetry={vi.fn()}
      onExit={vi.fn()}
      {...(props.backOff !== undefined ? { backOff: props.backOff } : {})}
      {...(props.onBackOff !== undefined ? { onBackOff: props.onBackOff } : {})}
    />
  );
  return outcome;
}

describe('ResultsCard', () => {
  it('mounts without the optional back-off props at all', () => {
    expect(() => renderCard()).not.toThrow();
    expect(screen.queryByLabelText(/tempo back-off/i)).toBeNull();
  });

  it('renders no offer when a suggestion is supplied without a handler', () => {
    // Half the API is not an offer: there would be no way to take it.
    renderCard({ backOff: suggestTempoBackOff(INSTANCE, { composite: 40 }) });
    expect(screen.queryByLabelText(/tempo back-off/i)).toBeNull();
  });

  it('renders no offer when a handler is supplied without a suggestion', () => {
    renderCard({ backOff: null, onBackOff: vi.fn() });
    expect(screen.queryByLabelText(/tempo back-off/i)).toBeNull();
  });

  it('offers the easier rung after a pass below C', () => {
    const outcome = makeOutcome('weak');
    expect(outcome.result.composite).toBeLessThan(72);

    renderCard({
      outcome,
      backOff: suggestTempoBackOff(INSTANCE, outcome.result),
      onBackOff: vi.fn(),
    });

    expect(screen.getByLabelText(/tempo back-off/i)).toBeDefined();
    // The concrete tempo is named, per the copy rules.
    expect(screen.getByText(/back up to 80 bpm/i)).toBeDefined();
    expect(screen.getByText(/drop to 80 bpm/i)).toBeDefined();
  });

  it('hands the easier instance back when the offer is taken', () => {
    const onBackOff = vi.fn();
    renderCard({
      backOff: suggestTempoBackOff(INSTANCE, { composite: 40 }),
      onBackOff,
    });

    screen.getByText(/drop to 80 bpm/i).click();

    expect(onBackOff).toHaveBeenCalledTimes(1);
    const passed = onBackOff.mock.calls[0]?.[0] as DrillInstance;
    expect(passed.bpm).toBe(80);
    expect(passed.tonic).toBe(INSTANCE.tonic);
    expect(passed.hand).toBe(INSTANCE.hand);
  });

  it('does not offer a back-off after a strong pass', () => {
    const outcome = makeOutcome('clean');
    expect(outcome.result.composite).toBeGreaterThanOrEqual(72);

    renderCard({
      outcome,
      backOff: suggestTempoBackOff(INSTANCE, outcome.result),
      onBackOff: vi.fn(),
    });

    expect(screen.queryByLabelText(/tempo back-off/i)).toBeNull();
  });

  it('shows the easier drill in letter names, never notation', () => {
    renderCard({
      backOff: suggestTempoBackOff(INSTANCE, { composite: 40 }),
      onBackOff: vi.fn(),
    });
    expect(screen.getByText(/C major · right hand/)).toBeDefined();
    expect(document.body.textContent).not.toMatch(/stave|staff|clef/i);
  });

  it('never shames the player', () => {
    renderCard({
      backOff: suggestTempoBackOff(INSTANCE, {
        composite: 30,
        hits: [{ isCrossing: true, deltaMs: -120 }],
      }),
      onBackOff: vi.fn(),
    });
    expect(document.body.textContent).not.toMatch(/\bwrong\b|\bfailed?\b|\bbad\b/i);
  });

  it('still says fingering is never scored', () => {
    // The offer may name a crossing; it must never claim to see a finger.
    renderCard({
      backOff: suggestTempoBackOff(INSTANCE, {
        composite: 30,
        hits: [{ isCrossing: true, deltaMs: -120 }],
      }),
      onBackOff: vi.fn(),
    });
    expect(screen.getByText(/fingering is\s+never scored/i)).toBeDefined();
  });
});
