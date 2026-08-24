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

/**
 * How far apart a chord's notes may land before the attack reads as spread.
 *
 * 45 ms sits between the `perfect` (35) and `great` (70) windows on purpose: a
 * chord whose notes all land inside the perfect window reads as tight, and one
 * whose spread exceeds a `great` is unambiguously rolled. Tunable, pinned by a
 * test.
 */
export const CHORD_SPREAD_TOLERANCE_MS = 45;

/**
 * Match window for chord material, wider than the monophonic default.
 *
 * A rolled chord is one gesture, not four separate late notes, so the matcher
 * needs room to claim all of its tones. This is the figure the scoring tests
 * already established for chord input.
 */
export const CHORD_MATCH_WINDOW_MS = 200;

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
  /**
   * Mean spread within onset groups, in milliseconds. 0 for monophonic input,
   * where every group holds one note and a spread is undefined.
   */
  readonly attackSpreadMs: number;
  /**
   * Coefficient of variation of velocity *within* groups, averaged.
   *
   * Reported and never scored. Voicing a melody note louder than the inner
   * voices is correct technique; penalising it would teach the wrong thing. It
   * is surfaced so a results card can describe the balance without claiming it
   * is a fault.
   */
  readonly meanBalanceCV: number;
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
    return {
      velocityCV: 0,
      ioiCV: 0,
      score: 100,
      velocities: [...velocities],
      attackSpreadMs: 0,
      meanBalanceCV: 0,
    };
  }

  const combined = (velocityCV + ioiCV) / 2;
  const score = 100 * (1 - clamp(combined, 0, EVENNESS_CV_CEILING) / EVENNESS_CV_CEILING);

  // Monophonic input has one note per onset, so a within-group spread and a
  // within-group balance are both undefined rather than zero-by-measurement.
  return {
    velocityCV,
    ioiCV,
    score,
    velocities: [...velocities],
    attackSpreadMs: 0,
    meanBalanceCV: 0,
  };
}

export interface EvennessSample {
  readonly velocity: number;
  readonly onsetMs: number;
  readonly groupIndex: number;
}

/**
 * Group-aware evenness, for material where notes share an onset.
 *
 * The ungrouped measure cannot describe a chord. Its inter-onset intervals
 * alternate between ~0 (within a chord) and a full beat (between chords), which
 * yields a coefficient of variation near 2 — far past the ceiling — so a
 * *flawless* chord performance scores zero on evenness, and scores worse the
 * better it is played, because tighter chords mean smaller intra-chord gaps.
 * With evenness weighted at 0.2 that caps the composite at 80, a grade C, and
 * puts gold mastery (evenness ≥ 85) permanently out of reach.
 *
 * So the signal is regrouped rather than reweighted. Three unitless terms, each
 * measured against the same `EVENNESS_CV_CEILING` the monophonic path uses:
 *
 *  1. `groupVelocityCV` — variation across each group's *mean* velocity: is
 *     every chord the same weight?
 *  2. `groupIoiCV` — variation across *inter-group* intervals: is the pulse
 *     steady? A chord counts as one onset.
 *  3. `attackTerm` — mean within-group spread against
 *     `CHORD_SPREAD_TOLERANCE_MS`: do a chord's notes land together? This is the
 *     skill the lost intra-chord signal was actually measuring, restated as
 *     something teachable.
 *
 * **Monophonic parity is load-bearing.** When every group holds one note, group
 * means are the velocities themselves, group onsets are the note onsets, and the
 * attack term is excluded — so this reduces *exactly* to `computeEvenness`. That
 * is what keeps every stored personal best and mastery star valid, and it is
 * asserted by test rather than by inspection.
 *
 * Reweighting evenness per drill was rejected: it would make the composite
 * non-comparable across drills, corrupting the mastery grid and the SRS
 * scheduler's rolling mean, and it would discard the most teachable chord skill.
 */
export function computeEvennessGrouped(samples: readonly EvennessSample[]): EvennessResult {
  const velocities = samples.map((s) => s.velocity);

  if (samples.length < 2) {
    return {
      velocityCV: 0,
      ioiCV: 0,
      score: 100,
      velocities,
      attackSpreadMs: 0,
      meanBalanceCV: 0,
    };
  }

  // Grouped by the timeline's own `groupIndex`, never by comparing onsets:
  // float equality is not a sound test for simultaneity, and the played onsets
  // are not simultaneous anyway — the spread between them is the thing being
  // measured.
  const byGroup = new Map<number, EvennessSample[]>();
  for (const sample of samples) {
    const existing = byGroup.get(sample.groupIndex);
    if (existing === undefined) byGroup.set(sample.groupIndex, [sample]);
    else existing.push(sample);
  }

  const groups = [...byGroup.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, members]) => {
      const onsets = members.map((m) => m.onsetMs);
      const vels = members.map((m) => m.velocity);
      return {
        // The moment the gesture landed is when its first note sounded, which is
        // what a listener hears as the attack.
        onsetMs: Math.min(...onsets),
        meanVelocity: mean(vels),
        spreadMs: members.length < 2 ? 0 : Math.max(...onsets) - Math.min(...onsets),
        balanceCV: members.length < 2 ? 0 : coefficientOfVariation(vels),
        size: members.length,
      };
    });

  const groupVelocityCV = coefficientOfVariation(groups.map((g) => g.meanVelocity));

  const groupIois: number[] = [];
  for (let i = 1; i < groups.length; i += 1) {
    const current = groups[i];
    const previous = groups[i - 1];
    if (current === undefined || previous === undefined) continue;
    groupIois.push(current.onsetMs - previous.onsetMs);
  }
  const groupIoiCV = coefficientOfVariation(groupIois);

  const attackSpreadMs = mean(groups.map((g) => g.spreadMs));
  const meanBalanceCV = mean(groups.map((g) => g.balanceCV));

  // Expressed on the same scale as the two CVs so all three can be averaged and
  // clamped against one ceiling: a spread equal to the tolerance contributes
  // exactly as much as a CV at the ceiling, i.e. zero score for that term.
  const attackTerm = (attackSpreadMs / CHORD_SPREAD_TOLERANCE_MS) * EVENNESS_CV_CEILING;

  const anyChords = groups.some((g) => g.size > 1);
  const terms = anyChords
    ? [groupVelocityCV, groupIoiCV, attackTerm]
    : // No group holds more than one note: the attack term is undefined, not
      // zero, and including it would inflate every monophonic score. Excluding
      // it is what makes this identical to `computeEvenness`.
      [groupVelocityCV, groupIoiCV];

  const combined = mean(terms);
  const score = 100 * (1 - clamp(combined, 0, EVENNESS_CV_CEILING) / EVENNESS_CV_CEILING);

  return {
    velocityCV: groupVelocityCV,
    ioiCV: groupIoiCV,
    score,
    velocities,
    attackSpreadMs,
    meanBalanceCV,
  };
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

  const groupIndexByNote = new Map(timeline.notes.map((n) => [n.index, n.groupIndex]));

  // Accuracy counts notes found. Extra notes cost combo, not accuracy — they
  // are penalised through the combo and the ghost count instead, so a player
  // who plays every right note plus one wrong one still reads as accurate.
  const accuracy = (matched.length / expectedNoteCount) * 100;

  // Timing is averaged over expected notes, not over matched notes, so misses
  // drag it down. Averaging over matched notes only would let someone play two
  // notes perfectly and score 100 on timing.
  const timingScore =
    hits.reduce((sum, h) => sum + TIMING_POINTS[h.timing], 0) / expectedNoteCount;

  /*
   * Routed on the timeline, not on the input.
   *
   * The monophonic branch is the *same call* it always was, so its result is
   * bit-identical to before this split existed — which is what keeps stored
   * personal bests and mastery stars valid. The grouped branch needs each hit's
   * `groupIndex`, which only the timeline knows, so the lookup happens here
   * rather than being threaded through `HitResult`.
   */
  const evenness = timeline.isPolyphonic
    ? computeEvennessGrouped(
        matched.map((h) => ({
          velocity: h.velocity ?? 0,
          onsetMs: h.playedTimeMs ?? 0,
          groupIndex: groupIndexByNote.get(h.noteIndex) ?? h.noteIndex,
        }))
      )
    : computeEvenness(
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
