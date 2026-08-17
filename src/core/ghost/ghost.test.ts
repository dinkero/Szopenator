import { describe, expect, it } from 'vitest';
import { noteOff, noteOn, sustain, type MidiEvent } from '../scoring/events';
import {
  DEFAULT_GHOST_DURATION_MS,
  MIN_GHOST_DURATION_MS,
  alignGhostToFirstNote,
  ghostNotesInWindow,
  ghostOnsetsInWindow,
  toGhostNotes,
} from './ghost';

describe('toGhostNotes', () => {
  it('pairs a note on with its note off', () => {
    const attempt = toGhostNotes([noteOn(60, 100, 90), noteOff(60, 400)]);

    expect(attempt.notes).toHaveLength(1);
    expect(attempt.notes[0]).toEqual({
      index: 0,
      note: 60,
      timeMs: 100,
      durationMs: 300,
      velocity: 90,
      releaseAssumed: false,
    });
  });

  it('returns an empty attempt for no events', () => {
    const attempt = toGhostNotes([]);
    expect(attempt.notes).toEqual([]);
    expect(attempt.firstNoteMs).toBeNull();
    expect(attempt.durationMs).toBe(0);
  });

  it('keeps a whole scale run in onset order', () => {
    const events: MidiEvent[] = [];
    for (let i = 0; i < 8; i += 1) {
      events.push(noteOn(60 + i, i * 250, 80));
      events.push(noteOff(60 + i, i * 250 + 200));
    }

    const attempt = toGhostNotes(events);
    expect(attempt.notes.map((n) => n.note)).toEqual([60, 61, 62, 63, 64, 65, 66, 67]);
    expect(attempt.notes.map((n) => n.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('sorts an out-of-order event stream by time', () => {
    // A stream merged from two format-1 tracks arrives interleaved.
    const attempt = toGhostNotes([noteOn(64, 500), noteOn(60, 0), noteOff(60, 200), noteOff(64, 700)]);
    expect(attempt.notes.map((n) => n.timeMs)).toEqual([0, 500]);
  });

  it('preserves velocity, since evenness is judged from it', () => {
    const attempt = toGhostNotes([noteOn(60, 0, 33), noteOff(60, 100)]);
    expect(attempt.notes[0]?.velocity).toBe(33);
  });

  it('takes the velocity from the attack, not the release', () => {
    const attempt = toGhostNotes([noteOn(60, 0, 120), noteOff(60, 100)]);
    expect(attempt.notes[0]?.velocity).toBe(120);
  });

  it('reports the first onset and the overall duration', () => {
    const attempt = toGhostNotes([noteOn(60, 250), noteOff(60, 500), noteOn(62, 600), noteOff(62, 900)]);
    expect(attempt.firstNoteMs).toBe(250);
    expect(attempt.durationMs).toBe(900);
  });

  it('carries no fingering field for a caller to misuse', () => {
    // MIDI cannot report which finger pressed a key, so a replay cannot either.
    const attempt = toGhostNotes([noteOn(60, 0), noteOff(60, 100)]);
    expect(attempt.notes[0]).not.toHaveProperty('finger');
  });
});

describe('toGhostNotes — re-struck pitches', () => {
  it('matches a release to the oldest unreleased attack of that pitch', () => {
    const attempt = toGhostNotes([
      noteOn(60, 0, 70),
      noteOff(60, 100),
      noteOn(60, 200, 90),
      noteOff(60, 300),
    ]);

    expect(attempt.notes).toHaveLength(2);
    expect(attempt.notes[0]).toMatchObject({ timeMs: 0, durationMs: 100, velocity: 70 });
    expect(attempt.notes[1]).toMatchObject({ timeMs: 200, durationMs: 100, velocity: 90 });
  });

  it('handles an overlapping double strike of one pitch', () => {
    // Two attacks then two releases: FIFO is the only reading a MIDI stream
    // supports, since events carry no voice id.
    const attempt = toGhostNotes([
      noteOn(60, 0, 60),
      noteOn(60, 50, 100),
      noteOff(60, 200),
      noteOff(60, 400),
    ]);

    expect(attempt.notes).toHaveLength(2);
    expect(attempt.notes[0]).toMatchObject({ timeMs: 0, durationMs: 200, velocity: 60 });
    expect(attempt.notes[1]).toMatchObject({ timeMs: 50, durationMs: 350, velocity: 100 });
  });

  it('closes a note-off before a note-on at the same instant', () => {
    // This is exactly the ordering the SMF writer produces for a repeated pitch,
    // so the earlier note must be the one closed.
    const attempt = toGhostNotes([noteOn(60, 0, 70), noteOff(60, 500), noteOn(60, 500, 90)], {
      endMs: 800,
    });

    expect(attempt.notes).toHaveLength(2);
    expect(attempt.notes[0]).toMatchObject({ timeMs: 0, durationMs: 500, releaseAssumed: false });
    expect(attempt.notes[1]).toMatchObject({ timeMs: 500, releaseAssumed: true });
  });

  it('keeps different pitches independent', () => {
    const attempt = toGhostNotes([
      noteOn(60, 0),
      noteOn(64, 10),
      noteOff(60, 100),
      noteOff(64, 300),
    ]);

    expect(attempt.notes.find((n) => n.note === 60)?.durationMs).toBe(100);
    expect(attempt.notes.find((n) => n.note === 64)?.durationMs).toBe(290);
  });
});

describe('toGhostNotes — held and orphaned notes', () => {
  it('gives a note with no release the default duration', () => {
    const attempt = toGhostNotes([noteOn(60, 100)]);

    expect(attempt.notes[0]?.durationMs).toBe(DEFAULT_GHOST_DURATION_MS);
    expect(attempt.notes[0]?.releaseAssumed).toBe(true);
  });

  it('closes a held note at the end of the attempt when one is given', () => {
    // Holding the last note of a scale is normal. Closing it at the real end is
    // more honest than a fixed guess.
    const attempt = toGhostNotes([noteOn(60, 1000)], { endMs: 2000 });

    expect(attempt.notes[0]?.durationMs).toBe(1000);
    expect(attempt.notes[0]?.releaseAssumed).toBe(true);
  });

  it('never produces a negative or zero-length span from a too-early end time', () => {
    const attempt = toGhostNotes([noteOn(60, 5000)], { endMs: 1000 });
    expect(attempt.notes[0]?.durationMs).toBe(MIN_GHOST_DURATION_MS);
  });

  it('honours an explicit default duration', () => {
    const attempt = toGhostNotes([noteOn(60, 0)], { defaultDurationMs: 750 });
    expect(attempt.notes[0]?.durationMs).toBe(750);
  });

  it('ignores a release with no attack', () => {
    // A key already held when the attempt began produces exactly this.
    const attempt = toGhostNotes([noteOff(60, 100), noteOn(62, 200), noteOff(62, 300)]);
    expect(attempt.notes.map((n) => n.note)).toEqual([62]);
  });

  it('ignores a stream of releases alone', () => {
    expect(toGhostNotes([noteOff(60, 0), noteOff(64, 10)]).notes).toEqual([]);
  });

  it('enforces a minimum duration on an instantaneous tap', () => {
    // A zero-length block would be invisible in the lane and silent in playback.
    const attempt = toGhostNotes([noteOn(60, 100), noteOff(60, 100)]);
    expect(attempt.notes[0]?.durationMs).toBe(MIN_GHOST_DURATION_MS);
  });

  it('keeps several notes held at the end', () => {
    const attempt = toGhostNotes([noteOn(60, 0), noteOn(64, 0), noteOn(67, 0)], { endMs: 1000 });
    expect(attempt.notes).toHaveLength(3);
    expect(attempt.notes.every((n) => n.releaseAssumed)).toBe(true);
  });
});

describe('toGhostNotes — chords and ordering', () => {
  it('orders a chord by pitch so drawing is deterministic', () => {
    const attempt = toGhostNotes([noteOn(67, 0), noteOn(60, 0), noteOn(64, 0)], { endMs: 500 });
    expect(attempt.notes.map((n) => n.note)).toEqual([60, 64, 67]);
  });

  it('keeps a rolled chord at its played onsets rather than quantising', () => {
    // Evenness and timing are the point of the ghost; smoothing a roll would
    // hide the very thing the player is comparing against.
    const attempt = toGhostNotes([
      noteOn(60, 0),
      noteOn(64, 18),
      noteOn(67, 41),
      noteOff(60, 500),
      noteOff(64, 500),
      noteOff(67, 500),
    ]);
    expect(attempt.notes.map((n) => n.timeMs)).toEqual([0, 18, 41]);
  });

  it('assigns indices in draw order after sorting', () => {
    const attempt = toGhostNotes([noteOn(67, 100), noteOn(60, 0)], { endMs: 500 });
    expect(attempt.notes.map((n) => [n.index, n.note])).toEqual([
      [0, 60],
      [1, 67],
    ]);
  });
});

describe('toGhostNotes — sustain', () => {
  it('collects a sustain span', () => {
    const attempt = toGhostNotes([sustain(true, 100), sustain(false, 900)]);
    expect(attempt.sustainSpans).toEqual([{ fromMs: 100, toMs: 900 }]);
  });

  it('does not open a second span for a repeated press', () => {
    const attempt = toGhostNotes([sustain(true, 100), sustain(true, 200), sustain(false, 900)]);
    expect(attempt.sustainSpans).toEqual([{ fromMs: 100, toMs: 900 }]);
  });

  it('closes a pedal still down at the end of the attempt', () => {
    const attempt = toGhostNotes([sustain(true, 100)], { endMs: 2000 });
    expect(attempt.sustainSpans).toEqual([{ fromMs: 100, toMs: 2000 }]);
  });

  it('ignores a release with no press', () => {
    expect(toGhostNotes([sustain(false, 100)]).sustainSpans).toEqual([]);
  });

  it('does not let the pedal lengthen a note span', () => {
    // The pedal affects the piano's release, not the key's. Stretching the block
    // would misrepresent what the player's hand did.
    const attempt = toGhostNotes([sustain(true, 0), noteOn(60, 100), noteOff(60, 200), sustain(false, 2000)]);
    expect(attempt.notes[0]?.durationMs).toBe(100);
  });

  it('handles several pedal presses across one attempt', () => {
    const attempt = toGhostNotes([
      sustain(true, 0),
      sustain(false, 500),
      sustain(true, 1000),
      sustain(false, 1500),
    ]);
    expect(attempt.sustainSpans).toEqual([
      { fromMs: 0, toMs: 500 },
      { fromMs: 1000, toMs: 1500 },
    ]);
  });
});

describe('alignGhostToFirstNote', () => {
  const attempt = toGhostNotes([
    noteOn(60, 2000, 80),
    noteOff(60, 2200),
    noteOn(62, 2500, 80),
    noteOff(62, 2700),
  ]);

  it('shifts every note so the first lands on the target', () => {
    // The count-off length is a setting, so a personal best recorded with four
    // beats would sit a bar early against a drill with two.
    const aligned = alignGhostToFirstNote(attempt, 1000);

    expect(aligned.firstNoteMs).toBe(1000);
    expect(aligned.notes.map((n) => n.timeMs)).toEqual([1000, 1500]);
  });

  it('preserves the intervals between notes exactly', () => {
    const aligned = alignGhostToFirstNote(attempt, 0);
    const gaps = aligned.notes.slice(1).map((n, i) => n.timeMs - (aligned.notes[i]?.timeMs ?? 0));
    expect(gaps).toEqual([500]);
  });

  it('preserves durations and velocities', () => {
    const aligned = alignGhostToFirstNote(attempt, 0);
    expect(aligned.notes.map((n) => n.durationMs)).toEqual(attempt.notes.map((n) => n.durationMs));
    expect(aligned.notes.map((n) => n.velocity)).toEqual(attempt.notes.map((n) => n.velocity));
  });

  it('shifts sustain spans with the notes', () => {
    const withPedal = toGhostNotes([sustain(true, 1900), noteOn(60, 2000), sustain(false, 2400)], {
      endMs: 3000,
    });
    const aligned = alignGhostToFirstNote(withPedal, 1000);
    expect(aligned.sustainSpans).toEqual([{ fromMs: 900, toMs: 1400 }]);
  });

  it('shifts the reported duration', () => {
    const aligned = alignGhostToFirstNote(attempt, 0);
    expect(aligned.durationMs).toBe(attempt.durationMs - 2000);
  });

  it('returns the attempt unchanged when there is nothing to align', () => {
    const empty = toGhostNotes([]);
    expect(alignGhostToFirstNote(empty, 1000)).toBe(empty);
  });

  it('is a no-op when the ghost already starts on target', () => {
    expect(alignGhostToFirstNote(attempt, 2000)).toBe(attempt);
  });

  it('can shift a ghost later as well as earlier', () => {
    const aligned = alignGhostToFirstNote(attempt, 4000);
    expect(aligned.notes.map((n) => n.timeMs)).toEqual([4000, 4500]);
  });
});

describe('ghostNotesInWindow', () => {
  const attempt = toGhostNotes([
    noteOn(60, 0),
    noteOff(60, 1000),
    noteOn(62, 2000),
    noteOff(62, 2100),
    noteOn(64, 5000),
    noteOff(64, 5100),
  ]);

  it('includes notes whose onset is inside the window', () => {
    expect(ghostNotesInWindow(attempt, 1900, 2200).map((n) => n.note)).toEqual([62]);
  });

  it('includes a long note whose onset is before the window but still sounding', () => {
    // Onset-only culling would make a long block vanish while still on screen.
    expect(ghostNotesInWindow(attempt, 500, 800).map((n) => n.note)).toEqual([60]);
  });

  it('excludes notes entirely outside the window', () => {
    expect(ghostNotesInWindow(attempt, 3000, 4000)).toEqual([]);
  });

  it('includes a note touching the window edge', () => {
    expect(ghostNotesInWindow(attempt, 2100, 2100).map((n) => n.note)).toEqual([62]);
  });

  it('returns everything for a window covering the attempt', () => {
    expect(ghostNotesInWindow(attempt, -1000, 10_000)).toHaveLength(3);
  });
});

describe('ghostOnsetsInWindow', () => {
  const attempt = toGhostNotes([noteOn(60, 0), noteOn(62, 100), noteOn(64, 200)], { endMs: 1000 });

  it('selects onsets by attack time, not by span overlap', () => {
    // A voice is triggered by its attack; a note already sounding must not be
    // re-triggered on the next scheduling tick.
    expect(ghostOnsetsInWindow(attempt, 50, 150).map((n) => n.note)).toEqual([62]);
  });

  it('is inclusive at the lower bound and exclusive at the upper', () => {
    // Half-open windows are what make consecutive scheduling ticks neither drop
    // nor duplicate a note.
    expect(ghostOnsetsInWindow(attempt, 0, 100).map((n) => n.note)).toEqual([60]);
    expect(ghostOnsetsInWindow(attempt, 100, 200).map((n) => n.note)).toEqual([62]);
  });

  it('covers every note exactly once across consecutive windows', () => {
    const first = ghostOnsetsInWindow(attempt, 0, 100);
    const second = ghostOnsetsInWindow(attempt, 100, 200);
    const third = ghostOnsetsInWindow(attempt, 200, 300);

    expect([...first, ...second, ...third].map((n) => n.note)).toEqual([60, 62, 64]);
  });

  it('returns nothing for an empty window', () => {
    expect(ghostOnsetsInWindow(attempt, 500, 500)).toEqual([]);
  });
});
