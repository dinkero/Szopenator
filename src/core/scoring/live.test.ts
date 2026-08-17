import { describe, expect, it } from 'vitest';
import { buildTimeline, scaleExercise, type NoteTimeline } from '../exercise/timeline';
import { noteOff, noteOn, sustain } from './events';
import { INITIAL_LIVE_STATE, LiveScorer, liveAccuracy } from './live';
import { scoreAttempt } from './scoring';

/** One octave of C major, quarter notes at 60 bpm: one note per second. */
function timeline(): NoteTimeline {
  return buildTimeline(
    scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      direction: 'up',
      countOffBeats: 4,
    })
  );
}

describe('LiveScorer matching', () => {
  it('starts from a clean state', () => {
    const scorer = new LiveScorer(timeline());
    expect(scorer.getState()).toEqual(INITIAL_LIVE_STATE);
  });

  it('grades a note played exactly on time as perfect', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    const update = scorer.handleEvent(noteOn(first.note, first.timeMs));

    expect(update.hits[0]?.timing).toBe('perfect');
    expect(update.hits[0]?.deltaMs).toBe(0);
    expect(update.state.combo).toBe(1);
  });

  it('reports a negative delta for an early note', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    const update = scorer.handleEvent(noteOn(first.note, first.timeMs - 50));
    expect(update.hits[0]?.deltaMs).toBe(-50);
    expect(update.hits[0]?.timing).toBe('great');
  });

  it('applies the latency offset before grading', () => {
    // Scoring must correct for measured latency on every path, live included.
    const line = timeline();
    const scorer = new LiveScorer(line, { inputLatencyOffsetMs: 40 });
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    // Played 40 ms late, but the offset says the pipeline adds 40 ms.
    const update = scorer.handleEvent(noteOn(first.note, first.timeMs + 40));
    expect(update.hits[0]?.deltaMs).toBe(0);
    expect(update.hits[0]?.timing).toBe('perfect');
  });

  it('treats a wrong octave as a ghost, not a near miss', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    const update = scorer.handleEvent(noteOn(first.note + 12, first.timeMs));

    expect(update.hits).toEqual([]);
    expect(update.ghosts).toHaveLength(1);
    expect(update.state.ghostCount).toBe(1);
  });

  it('ignores note-offs and sustain', () => {
    // Sustain blurs release, not attack; neither carries onset information.
    const scorer = new LiveScorer(timeline());
    expect(scorer.handleEvent(noteOff(60, 4000)).hits).toEqual([]);
    expect(scorer.handleEvent(sustain(true, 4000)).hits).toEqual([]);
    expect(scorer.getState()).toEqual(INITIAL_LIVE_STATE);
  });

  it('does not let one key satisfy two expected notes', () => {
    // Hammering one key must not fake a scale.
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    scorer.handleEvent(noteOn(first.note, first.timeMs));
    const second = scorer.handleEvent(noteOn(first.note, first.timeMs + 10));

    expect(second.ghosts).toHaveLength(1);
    expect(second.state.hitCount).toBe(1);
  });
});

describe('LiveScorer combo', () => {
  it('climbs with consecutive hits', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);

    for (const note of line.notes.slice(0, 5)) {
      scorer.handleEvent(noteOn(note.note, note.timeMs));
    }

    expect(scorer.getState().combo).toBe(5);
    expect(scorer.getState().maxCombo).toBe(5);
  });

  it('breaks on a ghost note', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const notes = line.notes;

    for (const note of notes.slice(0, 3)) {
      scorer.handleEvent(noteOn(note.note, note.timeMs));
    }
    const update = scorer.handleEvent(noteOn(13, notes[2]?.timeMs ?? 0));

    expect(update.comboBroken).toBe(true);
    expect(update.state.combo).toBe(0);
  });

  it('remembers the max combo after a break', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);

    for (const note of line.notes.slice(0, 4)) {
      scorer.handleEvent(noteOn(note.note, note.timeMs));
    }
    scorer.handleEvent(noteOn(13, 100_000));

    expect(scorer.getState().combo).toBe(0);
    expect(scorer.getState().maxCombo).toBe(4);
  });

  it('breaks when a note is skipped', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const [first, , third] = [line.notes[0], line.notes[1], line.notes[2]];
    if (first === undefined || third === undefined) throw new Error('timeline too short');

    scorer.handleEvent(noteOn(first.note, first.timeMs));
    const update = scorer.handleEvent(noteOn(third.note, third.timeMs));

    // The skipped note resolves as a miss, which breaks the run.
    expect(update.hits.some((h) => h.timing === 'miss')).toBe(true);
    expect(update.state.combo).toBe(1);
  });
});

describe('LiveScorer expiry', () => {
  it('resolves a note as missed once its window closes', () => {
    // The lane must turn red when a note becomes unplayable, not when the next
    // note happens to arrive.
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    const update = scorer.tick(first.timeMs + 500);

    expect(update.hits).toHaveLength(1);
    expect(update.hits[0]?.timing).toBe('miss');
    expect(update.state.missCount).toBe(1);
  });

  it('does not expire a note still inside its window', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    expect(scorer.tick(first.timeMs + 50).hits).toEqual([]);
  });

  it('is idempotent: a note expires only once', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    scorer.tick(first.timeMs + 500);
    const second = scorer.tick(first.timeMs + 900);

    expect(second.hits).toEqual([]);
    expect(scorer.getState().missCount).toBe(1);
  });

  it('does not let a late note claim an already-expired slot', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    scorer.tick(first.timeMs + 500);
    const update = scorer.handleEvent(noteOn(first.note, first.timeMs + 600));

    expect(update.ghosts).toHaveLength(1);
    expect(update.state.hitCount).toBe(0);
  });

  it('finish resolves every outstanding note as a miss', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    scorer.handleEvent(noteOn(first.note, first.timeMs));
    const update = scorer.finish();

    expect(update.hits).toHaveLength(line.notes.length - 1);
    expect(scorer.getState().resolved).toBe(line.notes.length);
  });

  it('finish on an untouched attempt misses everything', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    expect(scorer.finish().hits).toHaveLength(line.notes.length);
  });
});

describe('LiveScorer agreement with the final scorer', () => {
  it('reports the same max combo as scoreAttempt for a clean pass', () => {
    // Live feedback drives juice, but it must never contradict the results card.
    const line = timeline();
    const scorer = new LiveScorer(line);
    const events = line.notes.map((n) => noteOn(n.note, n.timeMs));

    for (const event of events) scorer.handleEvent(event);
    scorer.finish();

    const final = scoreAttempt(line, events);
    expect(scorer.getState().maxCombo).toBe(final.maxCombo);
    expect(scorer.getState().hitCount).toBe(line.notes.length);
  });

  it('agrees on hit and miss counts for a partial pass', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const events = line.notes.slice(0, 4).map((n) => noteOn(n.note, n.timeMs));

    for (const event of events) scorer.handleEvent(event);
    scorer.finish();

    const final = scoreAttempt(line, events);
    expect(scorer.getState().hitCount).toBe(
      final.counts.perfect + final.counts.great + final.counts.good
    );
    expect(scorer.getState().missCount).toBe(final.counts.miss);
  });

  it('agrees on ghost count when extra notes are played', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const events = [
      ...line.notes.map((n) => noteOn(n.note, n.timeMs)),
      noteOn(13, line.firstNoteMs + 10),
    ];

    for (const event of events) scorer.handleEvent(event);
    scorer.finish();

    expect(scorer.getState().ghostCount).toBe(scoreAttempt(line, events).ghostCount);
  });

  it('collects velocities in play order for the evenness ribbon', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);

    line.notes.slice(0, 3).forEach((n, i) => {
      scorer.handleEvent(noteOn(n.note, n.timeMs, 60 + i * 10));
    });

    expect(scorer.getState().velocities).toEqual([60, 70, 80]);
  });
});

describe('liveAccuracy', () => {
  it('reads 100 before anything has resolved', () => {
    // Starting at 0% would read as failure for the whole first half of a run.
    expect(liveAccuracy(INITIAL_LIVE_STATE)).toBe(100);
  });

  it('is measured over resolved notes, not the whole timeline', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const first = line.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    scorer.handleEvent(noteOn(first.note, first.timeMs));
    expect(liveAccuracy(scorer.getState())).toBe(100);
  });

  it('falls as notes are missed', () => {
    const line = timeline();
    const scorer = new LiveScorer(line);
    const [first, second] = [line.notes[0], line.notes[1]];
    if (first === undefined || second === undefined) throw new Error('timeline too short');

    scorer.handleEvent(noteOn(first.note, first.timeMs));
    scorer.tick(second.timeMs + 500);

    expect(liveAccuracy(scorer.getState())).toBe(50);
  });
});
