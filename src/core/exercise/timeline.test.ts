import { describe, expect, it } from 'vitest';
import { scaleNotes, scaleNotesUpDown } from '../theory/scale';
import { majorScaleFingering } from '../fingering/fingering';
import {
  SUBDIVISION_ORDER,
  TEMPO_LADDER,
  beatsPerNote,
  buildTimeline,
  difficultyLadder,
  exerciseNotes,
  ladderIndex,
  msPerBeat,
  msPerNote,
  nextRung,
  notesInWindow,
  previousRung,
  scaleExercise,
} from './timeline';

describe('tempo arithmetic', () => {
  it('converts bpm to milliseconds per beat', () => {
    expect(msPerBeat(60)).toBe(1000);
    expect(msPerBeat(120)).toBe(500);
    expect(msPerBeat(80)).toBe(750);
  });

  it('rejects a non-positive tempo', () => {
    expect(() => msPerBeat(0)).toThrow();
    expect(() => msPerBeat(-60)).toThrow();
  });

  it('scales note length by subdivision', () => {
    expect(msPerNote(60, 'quarter')).toBe(1000);
    expect(msPerNote(60, 'eighth')).toBe(500);
    expect(msPerNote(60, 'sixteenth')).toBe(250);
    expect(msPerNote(60, 'half')).toBe(2000);
    expect(msPerNote(60, 'whole')).toBe(4000);
  });

  it('halves the note length at each rung of the subdivision ladder', () => {
    for (let i = 1; i < SUBDIVISION_ORDER.length; i += 1) {
      const slower = beatsPerNote(SUBDIVISION_ORDER[i - 1]!);
      const faster = beatsPerNote(SUBDIVISION_ORDER[i]!);
      expect(faster).toBe(slower / 2);
    }
  });

  it('doubles the note rate when tempo doubles', () => {
    expect(msPerNote(120, 'quarter')).toBe(msPerNote(60, 'quarter') / 2);
  });
});

describe('count-off', () => {
  it('emits one click per count-off beat', () => {
    const timeline = buildTimeline(
      scaleExercise({ startNote: 60, hand: 'right', bpm: 60, subdivision: 'quarter' })
    );
    expect(timeline.countOff).toHaveLength(4);
    expect(timeline.countOff.map((c) => c.timeMs)).toEqual([0, 1000, 2000, 3000]);
  });

  it('accents only the downbeat', () => {
    const timeline = buildTimeline(
      scaleExercise({ startNote: 60, hand: 'right', bpm: 60, subdivision: 'quarter' })
    );
    expect(timeline.countOff.filter((c) => c.isDownbeat)).toHaveLength(1);
    expect(timeline.countOff[0]!.isDownbeat).toBe(true);
  });

  it('delays the first note until the count-off finishes', () => {
    const timeline = buildTimeline(
      scaleExercise({ startNote: 60, hand: 'right', bpm: 120, subdivision: 'eighth' })
    );
    // One bar of 4/4 at 120bpm is 2000ms.
    expect(timeline.firstNoteMs).toBe(2000);
    expect(timeline.notes[0]!.timeMs).toBe(2000);
  });

  it('supports skipping the count-off entirely', () => {
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 60,
        subdivision: 'quarter',
        countOffBeats: 0,
      })
    );
    expect(timeline.countOff).toEqual([]);
    expect(timeline.notes[0]!.timeMs).toBe(0);
  });

  it('rejects a negative or fractional count-off', () => {
    const base = { startNote: 60, hand: 'right' as const, bpm: 60, subdivision: 'quarter' as const };
    expect(() => buildTimeline(scaleExercise({ ...base, countOffBeats: -1 }))).toThrow();
    expect(() => buildTimeline(scaleExercise({ ...base, countOffBeats: 1.5 }))).toThrow();
  });
});

describe('note onsets', () => {
  it('spaces notes evenly by the subdivision', () => {
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 60,
        subdivision: 'quarter',
        direction: 'up',
        countOffBeats: 0,
      })
    );
    expect(timeline.notes.map((n) => n.timeMs)).toEqual([
      0, 1000, 2000, 3000, 4000, 5000, 6000, 7000,
    ]);
  });

  it('computes onsets absolutely, so long runs do not drift', () => {
    // A running-total implementation accumulates float error; this checks the
    // last onset of a long sixteenth-note run exactly.
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 110,
        subdivision: 'sixteenth',
        octaves: 3,
        direction: 'upDown',
        countOffBeats: 0,
      })
    );
    const last = timeline.notes.at(-1)!;
    expect(last.timeMs).toBeCloseTo(last.index * msPerNote(110, 'sixteenth'), 10);
  });

  it('keeps onsets strictly increasing', () => {
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 90,
        subdivision: 'eighth',
        octaves: 2,
      })
    );
    for (let i = 1; i < timeline.notes.length; i += 1) {
      expect(timeline.notes[i]!.timeMs).toBeGreaterThan(timeline.notes[i - 1]!.timeMs);
    }
  });

  it('indexes notes sequentially from zero', () => {
    const timeline = buildTimeline(
      scaleExercise({ startNote: 60, hand: 'right', bpm: 90, subdivision: 'eighth', octaves: 2 })
    );
    expect(timeline.notes.map((n) => n.index)).toEqual(
      timeline.notes.map((_, i) => i)
    );
  });

  it('leaves a gap between consecutive notes so repeats stay distinct', () => {
    const timeline = buildTimeline(
      scaleExercise({ startNote: 60, hand: 'right', bpm: 60, subdivision: 'quarter' })
    );
    expect(timeline.notes[0]!.durationMs).toBeLessThan(timeline.msPerNote);
  });

  it('includes the final note duration in the total length', () => {
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 60,
        subdivision: 'quarter',
        direction: 'up',
        countOffBeats: 4,
      })
    );
    // 4 beats count-off + 8 notes at 1000ms each.
    expect(timeline.totalMs).toBe(4000 + 8000);
  });
});

describe('note content', () => {
  it('runs a one-octave major scale up and down by default', () => {
    const spec = scaleExercise({ startNote: 60, hand: 'right', bpm: 60, subdivision: 'quarter' });
    expect(exerciseNotes(spec).notes).toEqual(scaleNotesUpDown(60, 'major', 1));
  });

  it('runs ascending only when asked', () => {
    const spec = scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      direction: 'up',
    });
    expect(exerciseNotes(spec).notes).toEqual(scaleNotes(60, 'major', 1));
  });

  it('runs descending as the reverse of ascending', () => {
    const spec = scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      direction: 'down',
    });
    const notes = exerciseNotes(spec).notes;
    expect(notes[0]).toBe(72);
    expect(notes.at(-1)).toBe(60);
  });

  it('attaches prescribed fingering for major scales', () => {
    const spec = scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      direction: 'up',
    });
    expect(exerciseNotes(spec).fingers).toEqual(majorScaleFingering(0, 'right', 1));
  });

  it('reverses the fingering along with a descending run', () => {
    const spec = scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      direction: 'down',
    });
    expect(exerciseNotes(spec).fingers).toEqual(
      [...majorScaleFingering(0, 'right', 1)].reverse()
    );
  });

  it('returns null fingers for shapes with no defined fingering', () => {
    // Better an honest null than an invented finger number.
    const spec = scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      scaleType: 'blues',
    });
    const { notes, fingers } = exerciseNotes(spec);
    expect(fingers).toHaveLength(notes.length);
    expect(fingers.every((f) => f === null)).toBe(true);
  });

  it('flags crossings on the timeline for the evenness coaching', () => {
    const timeline = buildTimeline(
      scaleExercise({
        startNote: 60,
        hand: 'right',
        bpm: 60,
        subdivision: 'quarter',
        direction: 'up',
      })
    );
    const crossings = timeline.notes.filter((n) => n.isCrossing);
    expect(crossings).toHaveLength(1);
    expect(crossings[0]!.note).toBe(65);
  });

  it('pairs one finger with every note across keys and octaves', () => {
    for (const tonic of [0, 1, 5, 6, 10]) {
      for (const octaves of [1, 2]) {
        const spec = scaleExercise({
          startNote: 60 + tonic,
          hand: 'left',
          bpm: 80,
          subdivision: 'eighth',
          octaves,
        });
        const { notes, fingers } = exerciseNotes(spec);
        expect(fingers).toHaveLength(notes.length);
      }
    }
  });

  it('rejects a non-positive or fractional octave count', () => {
    const base = { startNote: 60, hand: 'right' as const, bpm: 60, subdivision: 'quarter' as const };
    expect(() => buildTimeline(scaleExercise({ ...base, octaves: 0 }))).toThrow();
    expect(() => buildTimeline(scaleExercise({ ...base, octaves: 2.5 }))).toThrow();
  });
});

describe('difficulty ladder', () => {
  it('crosses 5 subdivisions with 7 tempos', () => {
    expect(difficultyLadder()).toHaveLength(35);
  });

  it('walks all tempos of a subdivision before advancing', () => {
    const ladder = difficultyLadder();
    expect(ladder.slice(0, 7).every((r) => r.subdivision === 'whole')).toBe(true);
    expect(ladder[6]!.bpm).toBe(120);
    expect(ladder[7]!.subdivision).toBe('half');
    expect(ladder[7]!.bpm).toBe(60);
  });

  it('increases note rate monotonically along the ladder', () => {
    const ladder = difficultyLadder();
    const rates = ladder.map((r) => msPerNote(r.bpm, r.subdivision));
    // Within a subdivision block the interval shrinks as tempo rises.
    for (let i = 1; i < 7; i += 1) {
      expect(rates[i]!).toBeLessThan(rates[i - 1]!);
    }
  });

  it('locates rungs by subdivision and tempo', () => {
    expect(ladderIndex('whole', 60)).toBe(0);
    expect(ladderIndex('sixteenth', 120)).toBe(34);
    expect(ladderIndex('quarter', 65)).toBe(-1);
  });

  it('backs off one rung when accuracy slips', () => {
    // Implements the "back up and review the slower tempos" guidance.
    expect(previousRung('whole', 70)).toEqual({ subdivision: 'whole', bpm: 60 });
    expect(previousRung('half', 60)).toEqual({ subdivision: 'whole', bpm: 120 });
  });

  it('cannot back off below the bottom rung', () => {
    expect(previousRung('whole', 60)).toBeNull();
  });

  it('advances one rung and stops at the top', () => {
    expect(nextRung('whole', 60)).toEqual({ subdivision: 'whole', bpm: 70 });
    expect(nextRung('whole', 120)).toEqual({ subdivision: 'half', bpm: 60 });
    expect(nextRung('sixteenth', 120)).toBeNull();
  });

  it('makes next and previous inverse operations', () => {
    for (const { subdivision, bpm } of difficultyLadder().slice(1)) {
      const back = previousRung(subdivision, bpm)!;
      expect(nextRung(back.subdivision, back.bpm)).toEqual({ subdivision, bpm });
    }
  });

  it('covers every tempo in the published ladder', () => {
    expect([...TEMPO_LADDER]).toEqual([60, 70, 80, 90, 100, 110, 120]);
  });
});

describe('notesInWindow', () => {
  const timeline = buildTimeline(
    scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      direction: 'up',
      countOffBeats: 0,
    })
  );

  it('returns only notes inside the window, inclusive', () => {
    const window = notesInWindow(timeline, 2000, 4000);
    expect(window.map((n) => n.timeMs)).toEqual([2000, 3000, 4000]);
  });

  it('returns nothing for a window past the end', () => {
    expect(notesInWindow(timeline, 100_000, 200_000)).toEqual([]);
  });

  it('returns everything for a window covering the whole run', () => {
    expect(notesInWindow(timeline, 0, timeline.totalMs)).toHaveLength(timeline.notes.length);
  });
});

describe('spec defaults', () => {
  it('defaults to a major scale, one octave, up and down, one bar count-off', () => {
    const spec = scaleExercise({ startNote: 60, hand: 'right', bpm: 90, subdivision: 'eighth' });
    expect(spec.scaleType).toBe('major');
    expect(spec.octaves).toBe(1);
    expect(spec.direction).toBe('upDown');
    expect(spec.countOffBeats).toBe(4);
  });

  it('builds a timeline for every ladder rung without error', () => {
    for (const { subdivision, bpm } of difficultyLadder()) {
      const timeline = buildTimeline(
        scaleExercise({ startNote: 60, hand: 'right', bpm, subdivision })
      );
      expect(timeline.notes.length).toBeGreaterThan(0);
      expect(timeline.totalMs).toBeGreaterThan(0);
    }
  });
});
