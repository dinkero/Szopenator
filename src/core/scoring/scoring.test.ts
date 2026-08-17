import { describe, expect, it } from 'vitest';
import { buildTimeline, scaleExercise, type NoteTimeline } from '../exercise/timeline';
import { noteOff, noteOn, sustain, type MidiEvent } from './events';
import {
  COMPOSITE_WEIGHTS,
  EVENNESS_CV_CEILING,
  MATCH_WINDOW_MS,
  TIMING_WINDOWS,
  coachingMessage,
  computeEvenness,
  computeMaxCombo,
  gradeComposite,
  gradeTiming,
  matchEvents,
  scoreAttempt,
} from './scoring';

/** Ascending C major, quarter notes at 60bpm, no count-off: onsets every 1000ms. */
function simpleTimeline(): NoteTimeline {
  return buildTimeline(
    scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      direction: 'up',
      countOffBeats: 0,
    })
  );
}

/** A flawless performance of a timeline: every note exactly on time, even touch. */
function perfectEvents(timeline: NoteTimeline, velocity = 80): MidiEvent[] {
  return timeline.notes.map((n) => noteOn(n.note, n.timeMs, velocity));
}

describe('gradeTiming', () => {
  it('applies the published windows', () => {
    expect(gradeTiming(0)).toBe('perfect');
    expect(gradeTiming(35)).toBe('perfect');
    expect(gradeTiming(36)).toBe('great');
    expect(gradeTiming(70)).toBe('great');
    expect(gradeTiming(71)).toBe('good');
    expect(gradeTiming(120)).toBe('good');
    expect(gradeTiming(121)).toBe('miss');
  });

  it('is tempo-independent', () => {
    // 35ms is 35ms at any tempo; this is what makes fast passes genuinely harder.
    expect(TIMING_WINDOWS.perfect).toBe(35);
    expect(TIMING_WINDOWS.great).toBe(70);
    expect(TIMING_WINDOWS.good).toBe(120);
  });
});

describe('gradeComposite', () => {
  it('maps composites to letter grades at the published thresholds', () => {
    expect(gradeComposite(100)).toBe('S');
    expect(gradeComposite(97)).toBe('S');
    expect(gradeComposite(96.9)).toBe('A');
    expect(gradeComposite(92)).toBe('A');
    expect(gradeComposite(84)).toBe('B');
    expect(gradeComposite(72)).toBe('C');
    expect(gradeComposite(71.9)).toBe('D');
    expect(gradeComposite(0)).toBe('D');
  });
});

describe('composite weights', () => {
  it('sums to exactly 1', () => {
    const total =
      COMPOSITE_WEIGHTS.accuracy + COMPOSITE_WEIGHTS.timing + COMPOSITE_WEIGHTS.evenness;
    expect(total).toBeCloseTo(1, 10);
  });
});

describe('matchEvents', () => {
  it('matches a flawless pass note for note', () => {
    const timeline = simpleTimeline();
    const { hits, ghosts } = matchEvents(timeline, perfectEvents(timeline));
    expect(hits.every((h) => h.timing === 'perfect')).toBe(true);
    expect(ghosts).toEqual([]);
  });

  it('reports early notes as negative delta and late as positive', () => {
    const timeline = simpleTimeline();
    const events = [noteOn(60, -50), noteOn(62, 1050)];
    const { hits } = matchEvents(timeline, events);
    expect(hits[0]!.deltaMs).toBe(-50);
    expect(hits[1]!.deltaMs).toBe(50);
  });

  it('ignores sustain events when matching onsets', () => {
    // A held pedal blurs release, not attack.
    const timeline = simpleTimeline();
    const events: MidiEvent[] = [
      sustain(true, 0),
      ...perfectEvents(timeline),
      sustain(false, 9000),
    ];
    const { hits, ghosts } = matchEvents(timeline, events);
    expect(hits.every((h) => h.timing === 'perfect')).toBe(true);
    expect(ghosts).toEqual([]);
  });

  it('ignores note-off events entirely', () => {
    const timeline = simpleTimeline();
    const events: MidiEvent[] = [];
    for (const n of timeline.notes) {
      events.push(noteOn(n.note, n.timeMs));
      events.push(noteOff(n.note, n.timeMs + 500));
    }
    const { hits, ghosts } = matchEvents(timeline, events);
    expect(hits.every((h) => h.timing === 'perfect')).toBe(true);
    expect(ghosts).toEqual([]);
  });

  it('treats a wrong octave as a miss plus a ghost, not a hit', () => {
    // Right letter, wrong octave is a wrong note. Pitch must match exactly.
    const timeline = simpleTimeline();
    const { hits, ghosts } = matchEvents(timeline, [noteOn(72, 0)]);
    expect(hits[0]!.timing).toBe('miss');
    expect(ghosts.some((g) => g.note === 72)).toBe(true);
  });

  it('counts extra notes as ghosts', () => {
    const timeline = simpleTimeline();
    const events = [...perfectEvents(timeline), noteOn(61, 500), noteOn(63, 1500)];
    const { hits, ghosts } = matchEvents(timeline, events);
    expect(hits.every((h) => h.timing === 'perfect')).toBe(true);
    expect(ghosts).toHaveLength(2);
  });

  it('refuses to let one event satisfy two expected notes', () => {
    // Hammering one key must not fake a scale.
    const timeline = simpleTimeline();
    const events = Array.from({ length: 8 }, (_, i) => noteOn(60, i * 1000));
    const { hits, ghosts } = matchEvents(timeline, events);
    expect(hits.filter((h) => h.deltaMs !== null)).toHaveLength(1);
    expect(ghosts).toHaveLength(7);
  });

  it('claims the nearest candidate when several are in range', () => {
    const timeline = simpleTimeline();
    const events = [noteOn(60, -100), noteOn(60, 10)];
    const { hits, ghosts } = matchEvents(timeline, events);
    expect(hits[0]!.deltaMs).toBe(10);
    expect(ghosts[0]!.timeMs).toBe(-100);
  });

  it('misses notes outside the match window', () => {
    const timeline = simpleTimeline();
    const { hits } = matchEvents(timeline, [noteOn(60, MATCH_WINDOW_MS + 1)]);
    expect(hits[0]!.timing).toBe('miss');
    expect(hits[0]!.deltaMs).toBeNull();
  });

  it('records nothing played for a silent attempt', () => {
    const timeline = simpleTimeline();
    const { hits, ghosts } = matchEvents(timeline, []);
    expect(hits.every((h) => h.timing === 'miss')).toBe(true);
    expect(hits.every((h) => h.playedTimeMs === null)).toBe(true);
    expect(ghosts).toEqual([]);
  });

  it('carries the crossing flag through to the hit', () => {
    const timeline = simpleTimeline();
    const { hits } = matchEvents(timeline, perfectEvents(timeline));
    const crossings = hits.filter((h) => h.isCrossing);
    expect(crossings).toHaveLength(1);
    expect(crossings[0]!.expectedNote).toBe(65);
  });

  it('accepts events in any order', () => {
    const timeline = simpleTimeline();
    const shuffled = [...perfectEvents(timeline)].reverse();
    const { hits } = matchEvents(timeline, shuffled);
    expect(hits.every((h) => h.timing === 'perfect')).toBe(true);
  });
});

describe('latency offset', () => {
  it('corrects a consistently late player back to perfect', () => {
    // The whole point: a 40ms system latency should not cost the player a grade.
    const timeline = simpleTimeline();
    const events = timeline.notes.map((n) => noteOn(n.note, n.timeMs + 40));

    const uncorrected = matchEvents(timeline, events);
    expect(uncorrected.hits.every((h) => h.timing === 'great')).toBe(true);

    const corrected = matchEvents(timeline, events, { inputLatencyOffsetMs: 40 });
    expect(corrected.hits.every((h) => h.timing === 'perfect')).toBe(true);
    expect(corrected.hits.every((h) => h.deltaMs === 0)).toBe(true);
  });

  it('defaults to zero offset', () => {
    const timeline = simpleTimeline();
    const events = timeline.notes.map((n) => noteOn(n.note, n.timeMs + 40));
    expect(matchEvents(timeline, events).hits[0]!.deltaMs).toBe(40);
  });

  it('applies the offset exactly once', () => {
    const timeline = simpleTimeline();
    const events = timeline.notes.map((n) => noteOn(n.note, n.timeMs + 100));
    const { hits } = matchEvents(timeline, events, { inputLatencyOffsetMs: 100 });
    expect(hits[0]!.deltaMs).toBe(0);
  });

  it('handles a negative offset', () => {
    const timeline = simpleTimeline();
    const events = timeline.notes.map((n) => noteOn(n.note, n.timeMs - 30));
    const { hits } = matchEvents(timeline, events, { inputLatencyOffsetMs: -30 });
    expect(hits.every((h) => h.deltaMs === 0)).toBe(true);
  });

  it('can rescue notes that would otherwise fall outside the match window', () => {
    const timeline = simpleTimeline();
    const events = timeline.notes.map((n) => noteOn(n.note, n.timeMs + 200));
    expect(matchEvents(timeline, events).hits[0]!.timing).toBe('miss');
    const corrected = matchEvents(timeline, events, { inputLatencyOffsetMs: 200 });
    expect(corrected.hits.every((h) => h.timing === 'perfect')).toBe(true);
  });
});

describe('rolled chords', () => {
  it('accepts a spread chord when the match window is widened', () => {
    // Chord drills widen the window so a rolled chord is not four misses.
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 60,
        subdivision: 'whole',
        direction: 'up',
        countOffBeats: 0,
      })
    );
    // First three notes of the scale played as a spread gesture.
    const events = [noteOn(60, 0), noteOn(62, 4030), noteOn(64, 8060)];
    const { hits } = matchEvents(timeline, events, { matchWindowMs: 200 });
    expect(hits.slice(0, 3).every((h) => h.deltaMs !== null)).toBe(true);
  });
});

describe('computeEvenness', () => {
  it('scores a perfectly even performance at 100', () => {
    const result = computeEvenness([80, 80, 80, 80], [0, 500, 1000, 1500]);
    expect(result.velocityCV).toBe(0);
    expect(result.ioiCV).toBe(0);
    expect(result.score).toBe(100);
  });

  it('penalises uneven velocities', () => {
    const even = computeEvenness([80, 80, 80, 80], [0, 500, 1000, 1500]);
    const uneven = computeEvenness([30, 110, 40, 120], [0, 500, 1000, 1500]);
    expect(uneven.score).toBeLessThan(even.score);
    expect(uneven.velocityCV).toBeGreaterThan(0);
  });

  it('penalises an unsteady pulse', () => {
    const ragged = computeEvenness([80, 80, 80, 80], [0, 200, 1000, 1100]);
    expect(ragged.ioiCV).toBeGreaterThan(0);
    expect(ragged.score).toBeLessThan(100);
  });

  it('floors at zero once variation reaches the ceiling', () => {
    const chaotic = computeEvenness([1, 127, 1, 127, 1], [0, 10, 900, 910, 2000]);
    expect(chaotic.score).toBe(0);
    expect((chaotic.velocityCV + chaotic.ioiCV) / 2).toBeGreaterThanOrEqual(
      EVENNESS_CV_CEILING
    );
  });

  it('never returns a score outside 0-100', () => {
    const cases: [number[], number[]][] = [
      [[80], [0]],
      [[1, 127], [0, 1]],
      [[64, 64, 64], [0, 100, 200]],
      [[0, 0, 0], [0, 1, 2]],
    ];
    for (const [velocities, onsets] of cases) {
      const { score } = computeEvenness(velocities, onsets);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
    }
  });

  it('treats fewer than two notes as even by convention', () => {
    expect(computeEvenness([], []).score).toBe(100);
    expect(computeEvenness([80], [0]).score).toBe(100);
  });

  it('survives all-zero velocities without dividing by zero', () => {
    const result = computeEvenness([0, 0, 0], [0, 500, 1000]);
    expect(Number.isFinite(result.score)).toBe(true);
    expect(result.velocityCV).toBe(0);
  });

  it('is scale-free: quiet even playing scores like loud even playing', () => {
    const quiet = computeEvenness([20, 20, 20, 20], [0, 500, 1000, 1500]);
    const loud = computeEvenness([110, 110, 110, 110], [0, 500, 1000, 1500]);
    expect(quiet.score).toBe(loud.score);
  });

  it('exposes per-note velocities for the evenness ribbon', () => {
    const result = computeEvenness([70, 75, 80], [0, 500, 1000]);
    expect(result.velocities).toEqual([70, 75, 80]);
  });
});

describe('computeMaxCombo', () => {
  it('counts the longest unbroken run', () => {
    const timeline = simpleTimeline();
    const { hits } = matchEvents(timeline, perfectEvents(timeline));
    expect(computeMaxCombo(hits)).toBe(8);
  });

  it('breaks the combo on a miss', () => {
    const timeline = simpleTimeline();
    const events = perfectEvents(timeline).filter((_, i) => i !== 3);
    const { hits, ghosts } = matchEvents(timeline, events);
    expect(computeMaxCombo(hits, ghosts)).toBe(4);
  });

  it('breaks the combo on a ghost note', () => {
    // A wrong note must cost the combo even though it matches no expected note.
    const timeline = simpleTimeline();
    const events = [...perfectEvents(timeline), noteOn(61, 3500)];
    const { hits, ghosts } = matchEvents(timeline, events);
    expect(computeMaxCombo(hits, ghosts)).toBeLessThan(8);
  });

  it('returns zero when nothing was played', () => {
    const timeline = simpleTimeline();
    const { hits } = matchEvents(timeline, []);
    expect(computeMaxCombo(hits)).toBe(0);
  });

  it('counts good and great notes towards the combo', () => {
    const timeline = simpleTimeline();
    const events = timeline.notes.map((n) => noteOn(n.note, n.timeMs + 100));
    const { hits } = matchEvents(timeline, events);
    expect(hits.every((h) => h.timing === 'good')).toBe(true);
    expect(computeMaxCombo(hits)).toBe(8);
  });
});

describe('scoreAttempt', () => {
  it('awards S for a flawless even pass', () => {
    const timeline = simpleTimeline();
    const result = scoreAttempt(timeline, perfectEvents(timeline));
    expect(result.accuracy).toBe(100);
    expect(result.timingScore).toBe(100);
    expect(result.evenness.score).toBe(100);
    expect(result.composite).toBeCloseTo(100, 6);
    expect(result.grade).toBe('S');
    expect(result.maxCombo).toBe(8);
  });

  it('awards D for silence', () => {
    const timeline = simpleTimeline();
    const result = scoreAttempt(timeline, []);
    expect(result.accuracy).toBe(0);
    expect(result.timingScore).toBe(0);
    expect(result.grade).toBe('D');
    expect(result.counts.miss).toBe(timeline.notes.length);
  });

  it('measures accuracy against expected notes, not played notes', () => {
    const timeline = simpleTimeline();
    const events = perfectEvents(timeline).slice(0, 4);
    const result = scoreAttempt(timeline, events);
    expect(result.accuracy).toBe(50);
    expect(result.expectedNoteCount).toBe(8);
  });

  it('does not let a short perfect burst score full timing', () => {
    // Timing averages over expected notes, so two perfect notes out of eight
    // cannot read as perfect timing.
    const timeline = simpleTimeline();
    const result = scoreAttempt(timeline, perfectEvents(timeline).slice(0, 2));
    expect(result.timingScore).toBeCloseTo(25, 6);
    expect(result.grade).toBe('D');
  });

  it('keeps accuracy intact when extra notes are played', () => {
    // Extra notes cost combo and show as ghosts; they do not dilute accuracy.
    const timeline = simpleTimeline();
    const clean = scoreAttempt(timeline, perfectEvents(timeline));
    const messy = scoreAttempt(timeline, [...perfectEvents(timeline), noteOn(61, 250)]);
    expect(messy.accuracy).toBe(clean.accuracy);
    expect(messy.ghostCount).toBe(1);
    expect(messy.maxCombo).toBeLessThan(clean.maxCombo);
  });

  it('tallies timing grades', () => {
    const timeline = simpleTimeline();
    const events = timeline.notes.map((n, i) =>
      noteOn(n.note, n.timeMs + (i < 4 ? 0 : 100))
    );
    const result = scoreAttempt(timeline, events);
    expect(result.counts.perfect).toBe(4);
    expect(result.counts.good).toBe(4);
    expect(result.counts.great).toBe(0);
    expect(result.counts.miss).toBe(0);
  });

  it('reports mean signed error so rushing is distinguishable from dragging', () => {
    const timeline = simpleTimeline();
    const rushing = scoreAttempt(
      timeline,
      timeline.notes.map((n) => noteOn(n.note, n.timeMs - 60))
    );
    const dragging = scoreAttempt(
      timeline,
      timeline.notes.map((n) => noteOn(n.note, n.timeMs + 60))
    );
    expect(rushing.meanDeltaMs).toBeCloseTo(-60, 6);
    expect(dragging.meanDeltaMs).toBeCloseTo(60, 6);
  });

  it('keeps the composite within 0-100 across a range of performances', () => {
    const timeline = simpleTimeline();
    const performances: MidiEvent[][] = [
      [],
      perfectEvents(timeline),
      perfectEvents(timeline).slice(0, 3),
      timeline.notes.map((n) => noteOn(n.note, n.timeMs + 90, 20 + (n.index % 5) * 20)),
      [...perfectEvents(timeline), noteOn(61, 100), noteOn(63, 200)],
    ];
    for (const events of performances) {
      const result = scoreAttempt(timeline, events);
      expect(result.composite).toBeGreaterThanOrEqual(0);
      expect(result.composite).toBeLessThanOrEqual(100);
    }
  });

  it('applies the latency offset through the full scoring path', () => {
    const timeline = simpleTimeline();
    const events = timeline.notes.map((n) => noteOn(n.note, n.timeMs + 45));
    const uncorrected = scoreAttempt(timeline, events);
    const corrected = scoreAttempt(timeline, events, { inputLatencyOffsetMs: 45 });
    expect(corrected.composite).toBeGreaterThan(uncorrected.composite);
    expect(corrected.grade).toBe('S');
  });

  it('refuses to score an empty timeline rather than reporting zero', () => {
    const timeline = simpleTimeline();
    const empty: NoteTimeline = { ...timeline, notes: [] };
    expect(() => scoreAttempt(empty, [])).toThrow();
  });

  it('scores a held sustain pedal identically to no pedal', () => {
    const timeline = simpleTimeline();
    const withPedal: MidiEvent[] = [sustain(true, -10), ...perfectEvents(timeline)];
    expect(scoreAttempt(timeline, withPedal).composite).toBe(
      scoreAttempt(timeline, perfectEvents(timeline)).composite
    );
  });
});

describe('coachingMessage', () => {
  it('never uses shaming language', () => {
    const timeline = simpleTimeline();
    const performances: MidiEvent[][] = [
      [],
      perfectEvents(timeline),
      perfectEvents(timeline).slice(0, 3),
      timeline.notes.map((n) => noteOn(n.note, n.timeMs - 80)),
      timeline.notes.map((n) => noteOn(n.note, n.timeMs + 80)),
      timeline.notes.map((n) => noteOn(n.note, n.timeMs, 10 + (n.index % 4) * 35)),
      [...perfectEvents(timeline), noteOn(61, 120)],
    ];
    for (const events of performances) {
      const message = coachingMessage(scoreAttempt(timeline, events), 100);
      expect(message.toLowerCase()).not.toContain('wrong');
      expect(message.toLowerCase()).not.toContain('bad');
      expect(message.toLowerCase()).not.toContain('fail');
      expect(message.length).toBeGreaterThan(0);
    }
  });

  it('suggests backing off the tempo when accuracy is low', () => {
    const timeline = simpleTimeline();
    const result = scoreAttempt(timeline, perfectEvents(timeline).slice(0, 3));
    expect(coachingMessage(result, 100)).toContain('80 bpm');
  });

  it('never suggests a tempo below the bottom of the ladder', () => {
    const timeline = simpleTimeline();
    const result = scoreAttempt(timeline, perfectEvents(timeline).slice(0, 3));
    expect(coachingMessage(result, 60)).toContain('60 bpm');
  });

  it('celebrates a flawless pass', () => {
    const timeline = simpleTimeline();
    const result = scoreAttempt(timeline, perfectEvents(timeline));
    expect(coachingMessage(result, 120)).toContain('120 bpm');
  });
});
