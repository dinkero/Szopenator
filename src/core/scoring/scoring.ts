/**
 * Scoring: matching played events to expected notes, and grading the result.
 *
 * Design constraints that shaped this module:
 *
 *  - **Latency offset is applied from day one.** `inputLatencyOffsetMs` is
 *    subtracted from every played onset before comparison, whether or not the
 *    calibration wizard has run. Adding it later would re-tune every timing
 *    window and invalidate every stored personal best.
 *  - **Fingering is never scored.** MIDI cannot report which finger played a
 *    key, so nothing here looks at fingers.
 *  - **Sustain does not affect onset matching.** A held pedal blurs release,
 *    not attack, so sustain events are ignored by the matcher.
 *  - **Timing windows are absolute, not tempo-relative.** 35ms is 35ms whether
 *    the player is at 60 or 120 bpm; this is what makes fast passes genuinely
 *    harder and makes grades comparable across the ladder.
 */

import type { MidiNote } from '../theory/pitch';
import type { NoteTimeline, TimelineNote } from '../exercise/timeline';
import { noteOnEvents, type MidiEvent } from './events';

export type TimingGrade = 'perfect' | 'great' | 'good' | 'miss';

/** Absolute timing windows in milliseconds, measured from the expected onset. */
export const TIMING_WINDOWS = {
  perfect: 35,
  great: 70,
  good: 120,
} as const;

/**
 * Widest deviation still considered an attempt at a given note. Beyond this the
 * note is a miss and the played event becomes a ghost.
 */
export const MATCH_WINDOW_MS = 180;

export type Grade = 'S' | 'A' | 'B' | 'C' | 'D';

/** Composite thresholds for each letter grade. */
export const GRADE_THRESHOLDS: readonly { grade: Grade; min: number }[] = [
  { grade: 'S', min: 97 },
  { grade: 'A', min: 92 },
  { grade: 'B', min: 84 },
  { grade: 'C', min: 72 },
  { grade: 'D', min: 0 },
];

/** Weights of the three scored dimensions. They must sum to 1. */
export const COMPOSITE_WEIGHTS = {
  accuracy: 0.45,
  timing: 0.35,
  evenness: 0.2,
} as const;

/** Evenness saturates here: a combined CV at or above this scores zero. */
export const EVENNESS_CV_CEILING = 0.25;

export interface HitResult {
  /** Index of the expected note in the timeline. */
  readonly noteIndex: number;
  readonly expectedNote: MidiNote;
  readonly expectedTimeMs: number;
  /** Latency-corrected onset of the matched event, or `null` for a miss. */
  readonly playedTimeMs: number | null;
  /** Signed error: negative is early, positive is late. `null` for a miss. */
  readonly deltaMs: number | null;
  readonly velocity: number | null;
  readonly timing: TimingGrade;
  /** True when this note sits at a thumb-under or finger-over crossing. */
  readonly isCrossing: boolean;
}

export interface GhostNote {
  readonly note: MidiNote;
  readonly timeMs: number;
  readonly velocity: number;
}

export interface EvennessResult {
  /** Coefficient of variation of velocities. */
  readonly velocityCV: number;
  /** Coefficient of variation of inter-onset intervals. */
  readonly ioiCV: number;
  /** 0–100, higher is more even. */
  readonly score: number;
  /** Per-note velocities, in play order — drives the evenness ribbon. */
  readonly velocities: readonly number[];
}

export interface DrillResult {
  readonly hits: readonly HitResult[];
  readonly ghosts: readonly GhostNote[];
  /** 0–100: matched notes as a share of expected notes. */
  readonly accuracy: number;
  /** 0–100: how tightly the matched notes landed. */
  readonly timingScore: number;
  readonly evenness: EvennessResult;
  /** 0–100 weighted total. */
  readonly composite: number;
  readonly grade: Grade;
  readonly maxCombo: number;
  readonly counts: Readonly<Record<TimingGrade, number>>;
  readonly ghostCount: number;
  /** Mean signed timing error of matched notes; negative means rushing. */
  readonly meanDeltaMs: number;
  readonly expectedNoteCount: number;
}

export interface ScoringOptions {
  /**
   * Measured input+output latency in milliseconds, subtracted from every played
   * onset. Positive means the player's notes arrive late relative to the click.
   */
  readonly inputLatencyOffsetMs?: number;
  /**
   * Widest deviation still treated as an attempt at a note. Chord drills widen
   * this so a rolled chord is not punished as four separate misses.
   */
  readonly matchWindowMs?: number;
}

/** Grades a single timing deviation. */
export function gradeTiming(absDeltaMs: number): TimingGrade {
  if (absDeltaMs <= TIMING_WINDOWS.perfect) return 'perfect';
  if (absDeltaMs <= TIMING_WINDOWS.great) return 'great';
  if (absDeltaMs <= TIMING_WINDOWS.good) return 'good';
  return 'miss';
}

/** Points awarded per timing grade when computing the timing score. */
const TIMING_POINTS: Readonly<Record<TimingGrade, number>> = {
  perfect: 100,
  great: 80,
  good: 55,
  miss: 0,
};

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Population standard deviation. */
function stdev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Coefficient of variation: standard deviation over mean.
 *
 * Returns 0 for a mean of zero, which happens only in degenerate input (all
 * velocities zero). A CV is scale-free, which is what makes it a fair measure of
 * evenness across both loud and quiet playing.
 */
function coefficientOfVariation(values: readonly number[]): number {
  const m = mean(values);
  if (m === 0) return 0;
  return stdev(values) / m;
}

/**
 * Measures evenness of touch and pulse — the central technical goal of the
 * scale material.
 *
 * Two coefficients of variation are averaged: one over velocities (is every
 * note struck with the same weight?) and one over inter-onset intervals (is the
 * pulse steady?). Fewer than two matched notes yields a perfect score by
 * convention, since variation is undefined.
 */
export function computeEvenness(
  velocities: readonly number[],
  onsets: readonly number[]
): EvennessResult {
  const velocityCV = coefficientOfVariation(velocities);

  const iois: number[] = [];
  for (let i = 1; i < onsets.length; i += 1) {
    const current = onsets[i];
    const previous = onsets[i - 1];
    if (current === undefined || previous === undefined) continue;
    iois.push(current - previous);
  }
  const ioiCV = coefficientOfVariation(iois);

  if (velocities.length < 2) {
    return { velocityCV: 0, ioiCV: 0, score: 100, velocities: [...velocities] };
  }

  const combined = (velocityCV + ioiCV) / 2;
  const score = 100 * (1 - clamp(combined, 0, EVENNESS_CV_CEILING) / EVENNESS_CV_CEILING);

  return { velocityCV, ioiCV, score, velocities: [...velocities] };
}

/** Maps a composite score to a letter grade. */
export function gradeComposite(composite: number): Grade {
  for (const { grade, min } of GRADE_THRESHOLDS) {
    if (composite >= min) return grade;
  }
  return 'D';
}

/**
 * Matches played note-ons against expected notes.
 *
 * The matcher is greedy over expected notes in time order. For each expected
 * note it takes the nearest unclaimed note-on of the same pitch within the match
 * window. Each event can satisfy at most one expected note, so hammering one key
 * cannot fake a whole scale — the repeats become ghosts.
 *
 * Octave errors are genuinely wrong notes: pitch must match exactly, not by
 * pitch class. Playing the right letter in the wrong octave produces a miss plus
 * a ghost, which is the honest reading.
 */
export function matchEvents(
  timeline: NoteTimeline,
  events: readonly MidiEvent[],
  options: ScoringOptions = {}
): { hits: HitResult[]; ghosts: GhostNote[] } {
  const latency = options.inputLatencyOffsetMs ?? 0;
  const matchWindow = options.matchWindowMs ?? MATCH_WINDOW_MS;

  // Sustain events are deliberately dropped: the pedal affects release, not
  // attack, and onset matching is all this function does.
  const played = noteOnEvents(events).map((e) => ({
    note: e.note,
    // Latency correction happens exactly once, here, before any comparison.
    time: e.time - latency,
    velocity: e.velocity,
    claimed: false,
  }));

  const hits: HitResult[] = timeline.notes.map((expected: TimelineNote) => {
    let match: (typeof played)[number] | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const candidate of played) {
      if (candidate.claimed) continue;
      if (candidate.note !== expected.note) continue;

      const distance = Math.abs(candidate.time - expected.timeMs);
      if (distance <= matchWindow && distance < bestDistance) {
        bestDistance = distance;
        match = candidate;
      }
    }

    if (match === undefined) {
      return {
        noteIndex: expected.index,
        expectedNote: expected.note,
        expectedTimeMs: expected.timeMs,
        playedTimeMs: null,
        deltaMs: null,
        velocity: null,
        timing: 'miss',
        isCrossing: expected.isCrossing,
      };
    }

    match.claimed = true;
    const delta = match.time - expected.timeMs;

    return {
      noteIndex: expected.index,
      expectedNote: expected.note,
      expectedTimeMs: expected.timeMs,
      playedTimeMs: match.time,
      deltaMs: delta,
      velocity: match.velocity,
      timing: gradeTiming(Math.abs(delta)),
      isCrossing: expected.isCrossing,
    };
  });

  const ghosts: GhostNote[] = played
    .filter((p) => !p.claimed)
    .map((p) => ({ note: p.note, timeMs: p.time, velocity: p.velocity }));

  return { hits, ghosts };
}

/**
 * Longest run of consecutive non-miss notes.
 *
 * Ghosts do not appear in the hit list, so they are passed in separately: a
 * wrong note breaks the combo even though it does not correspond to any expected
 * note. Without this, the player could spray extra notes with no consequence to
 * their combo.
 */
export function computeMaxCombo(
  hits: readonly HitResult[],
  ghosts: readonly GhostNote[] = []
): number {
  // Build a merged timeline of "events that affect the combo", in time order.
  const breakTimes = ghosts.map((g) => g.timeMs).sort((a, b) => a - b);

  let best = 0;
  let current = 0;
  let ghostCursor = 0;

  for (const hit of hits) {
    const reference = hit.playedTimeMs ?? hit.expectedTimeMs;

    // Any ghost played before this note breaks the run first.
    for (;;) {
      const nextBreak = breakTimes[ghostCursor];
      if (nextBreak === undefined || nextBreak > reference) break;
      current = 0;
      ghostCursor += 1;
    }

    if (hit.timing === 'miss') {
      current = 0;
    } else {
      current += 1;
      best = Math.max(best, current);
    }
  }

  return best;
}

/**
 * Scores a complete attempt.
 *
 * An empty expected timeline is a caller error rather than a zero score: there
 * is nothing meaningful to grade, and returning 0 would silently corrupt
 * averages and personal bests.
 */
export function scoreAttempt(
  timeline: NoteTimeline,
  events: readonly MidiEvent[],
  options: ScoringOptions = {}
): DrillResult {
  const expectedNoteCount = timeline.notes.length;
  if (expectedNoteCount === 0) {
    throw new Error('Cannot score an attempt against an empty timeline');
  }

  const { hits, ghosts } = matchEvents(timeline, events, options);

  const counts: Record<TimingGrade, number> = { perfect: 0, great: 0, good: 0, miss: 0 };
  for (const hit of hits) counts[hit.timing] += 1;

  const matched = hits.filter((h) => h.deltaMs !== null);

  // Accuracy counts notes found. Extra notes cost combo, not accuracy — they
  // are penalised through the combo and the ghost count instead, so a player
  // who plays every right note plus one wrong one still reads as accurate.
  const accuracy = (matched.length / expectedNoteCount) * 100;

  // Timing is averaged over expected notes, not over matched notes, so misses
  // drag it down. Averaging over matched notes only would let someone play two
  // notes perfectly and score 100 on timing.
  const timingScore =
    hits.reduce((sum, h) => sum + TIMING_POINTS[h.timing], 0) / expectedNoteCount;

  const evenness = computeEvenness(
    matched.map((h) => h.velocity ?? 0),
    matched.map((h) => h.playedTimeMs ?? 0)
  );

  const composite =
    COMPOSITE_WEIGHTS.accuracy * accuracy +
    COMPOSITE_WEIGHTS.timing * timingScore +
    COMPOSITE_WEIGHTS.evenness * evenness.score;

  const deltas = matched.map((h) => h.deltaMs ?? 0);

  return {
    hits,
    ghosts,
    accuracy,
    timingScore,
    evenness,
    composite,
    grade: gradeComposite(composite),
    maxCombo: computeMaxCombo(hits, ghosts),
    counts,
    ghostCount: ghosts.length,
    meanDeltaMs: mean(deltas),
    expectedNoteCount,
  };
}

/**
 * Coaching line for a result.
 *
 * Copy rules: encouraging, specific, challenge-framed. Never the word "wrong",
 * never shaming. The most actionable observation wins, which is why rushing at
 * crossings is checked before generic timing.
 */
export function coachingMessage(result: DrillResult, bpm: number): string {
  const crossingHits = result.hits.filter((h) => h.isCrossing && h.deltaMs !== null);
  const crossingMean =
    crossingHits.length > 0 ? mean(crossingHits.map((h) => h.deltaMs ?? 0)) : 0;

  if (crossingHits.length > 0 && crossingMean < -TIMING_WINDOWS.perfect) {
    return `Your crossings are rushing. Back up to ${Math.max(60, bpm - 10)} bpm and nail the thumb move.`;
  }
  if (result.accuracy < 80) {
    return `Take it slower — drop to ${Math.max(60, bpm - 20)} bpm and let every note land clean.`;
  }
  if (result.evenness.score < 70) {
    return 'Solid notes. Now even out your touch — aim for every note at the same weight.';
  }
  if (result.meanDeltaMs < -TIMING_WINDOWS.perfect) {
    return 'You are ahead of the click. Breathe, and let the beat come to you.';
  }
  if (result.meanDeltaMs > TIMING_WINDOWS.perfect) {
    return 'You are just behind the click. Lean into the beat a little.';
  }
  if (result.grade === 'S') {
    return `Flawless at ${bpm} bpm. Take it up a notch.`;
  }
  if (result.ghostCount > 0) {
    return 'Nearly there — trim the extra notes and this is a clean pass.';
  }
  return `Good pass at ${bpm} bpm. Push the tempo when it feels easy.`;
}
