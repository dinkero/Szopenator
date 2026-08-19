/**
 * End-to-end drill loop, without React or hardware.
 *
 * This is the test that proves the vertical slice actually works: a virtual
 * keyboard press travels through the input bus, gets rebased onto the attempt
 * clock, drives the live scorer, is captured by the recorder, and comes back out
 * as a Standard MIDI File — with the final grade agreeing with the live counters
 * the whole way.
 *
 * Every layer below the UI is exercised here, which is what makes it possible to
 * trust the drill on a Mac with no piano attached.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { buildTimeline, scaleExercise } from '../core/exercise/timeline';
import { LiveScorer } from '../core/scoring/live';
import { scoreAttempt } from '../core/scoring/scoring';
import { awardXp, difficultyMultiplierForRung } from '../core/progression/xp';
import { recordAttempt, emptyCell } from '../core/progression/mastery';
import { InputBus } from '../midi/InputBus';
import { VirtualKeyboard, KEY_LAYOUT } from '../midi/VirtualKeyboard';
import { AttemptRecorder } from '../midi/recorder';
import { closeDanglingNotes, writeSmf } from '../midi/smf';
import { readSmf } from '../midi/smfRead';
import { toGhostNotes } from '../core/ghost/ghost';
import { scaleNotesUpDown } from '../core/theory/scale';
import { BLUES_SCALE_ID, makeInstance, rungIndexFor } from '../data/drills';

/** Stub event target so the virtual keyboard can be driven synthetically. */
class StubTarget implements EventTarget {
  private readonly handlers = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (typeof listener !== 'function') return;
    const set = this.handlers.get(type) ?? new Set<EventListener>();
    set.add(listener);
    this.handlers.set(type, set);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (typeof listener !== 'function') return;
    this.handlers.get(type)?.delete(listener);
  }

  dispatchEvent(): boolean {
    return true;
  }

  fire(type: string, event: unknown): void {
    for (const handler of this.handlers.get(type) ?? []) handler(event as Event);
  }
}

function keyEvent(code: string): KeyboardEvent {
  return {
    code,
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: null,
    preventDefault: () => undefined,
  } as unknown as KeyboardEvent;
}

/** Physical key code that sounds a given note at a base octave. */
function codeForNote(note: number, baseNote: number): string {
  const offset = note - baseNote;
  const entry = Object.entries(KEY_LAYOUT).find(([, value]) => value === offset);
  if (entry === undefined) throw new Error(`No key maps to note ${note}`);
  return entry[0];
}

describe('full drill loop via the virtual keyboard', () => {
  const instance = makeInstance({
    tonic: 0,
    hand: 'right',
    bpm: 60,
    subdivision: 'quarter',
  });

  const timeline = buildTimeline(
    scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm: 60,
      subdivision: 'quarter',
      direction: 'upDown',
      countOffBeats: 4,
    })
  );

  let clock: number;
  let bus: InputBus;
  let keyboard: VirtualKeyboard;
  let recorder: AttemptRecorder;
  let scorer: LiveScorer;
  let target: StubTarget;

  beforeEach(() => {
    clock = 0;
    bus = new InputBus({ clock: () => clock });
    keyboard = new VirtualKeyboard({ bus, baseNote: 60 });
    recorder = new AttemptRecorder(bus);
    scorer = new LiveScorer(timeline);
    target = new StubTarget();
    keyboard.attach(target);

    bus.subscribe(({ event }) => {
      scorer.handleEvent(event);
    });
  });

  /** Plays the whole scale perfectly in time. */
  function playPerfectly(): void {
    for (const note of timeline.notes) {
      clock = note.timeMs;
      const code = codeForNote(note.note, keyboard.getBaseNote());
      target.fire('keydown', keyEvent(code));
      clock = note.timeMs + 200;
      target.fire('keyup', keyEvent(code));
    }
  }

  it('plays a full scale end to end and grades it S', () => {
    recorder.start();
    bus.startAttempt(0);

    playPerfectly();

    recorder.stop();
    bus.endAttempt();

    const result = scoreAttempt(timeline, recorder.captured());

    expect(result.accuracy).toBe(100);
    expect(result.counts.perfect).toBe(timeline.notes.length);
    expect(result.counts.miss).toBe(0);
    expect(result.ghostCount).toBe(0);
    expect(result.grade).toBe('S');
  });

  it('keeps live counters in agreement with the final score', () => {
    // Live feedback drives the juice; the card drives the record. They must
    // never contradict each other.
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    scorer.finish();
    recorder.stop();

    const final = scoreAttempt(timeline, recorder.captured());

    expect(scorer.getState().hitCount).toBe(timeline.notes.length);
    expect(scorer.getState().missCount).toBe(0);
    expect(scorer.getState().maxCombo).toBe(final.maxCombo);
    expect(scorer.getState().ghostCount).toBe(final.ghostCount);
  });

  it('builds a combo across the whole run', () => {
    bus.startAttempt(0);
    playPerfectly();
    expect(scorer.getState().maxCombo).toBe(timeline.notes.length);
  });

  it('captures every note plus its release in the archive', () => {
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    recorder.stop();

    const captured = recorder.captured();
    const ons = captured.filter((e) => e.kind === 'noteOn');
    const offs = captured.filter((e) => e.kind === 'noteOff');

    expect(ons).toHaveLength(timeline.notes.length);
    expect(offs).toHaveLength(timeline.notes.length);
  });

  it('writes a well-formed MIDI file from the captured attempt', () => {
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    recorder.stop();

    const bytes = writeSmf(closeDanglingNotes(recorder.captured(), timeline.totalMs), {
      bpm: instance.bpm,
      trackName: instance.label,
    });

    // Header magic and a track chunk whose declared length reaches EOF.
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('MThd');
    expect(String.fromCharCode(...bytes.slice(14, 18))).toBe('MTrk');

    const declared =
      ((bytes[18] ?? 0) << 24) |
      ((bytes[19] ?? 0) << 16) |
      ((bytes[20] ?? 0) << 8) |
      (bytes[21] ?? 0);
    expect(bytes.length - 22).toBe(declared);
  });

  it('awards XP proportional to the performance', () => {
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    recorder.stop();

    const result = scoreAttempt(timeline, recorder.captured());
    const xp = awardXp({
      composite: result.composite,
      maxCombo: result.maxCombo,
      streakDays: 0,
      difficultyMultiplier: difficultyMultiplierForRung(
        rungIndexFor(instance.subdivision, instance.bpm)
      ),
    });

    expect(xp.total).toBeGreaterThan(0);
  });

  it('records the attempt into a mastery cell', () => {
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    recorder.stop();

    const result = scoreAttempt(timeline, recorder.captured());
    const cell = recordAttempt(
      emptyCell(instance.cellId),
      {
        grade: result.grade,
        bpm: instance.bpm,
        composite: result.composite,
        evenness: result.evenness.score,
      },
      '2026-01-15'
    );

    expect(cell.attempts).toBe(1);
    expect(cell.tier).not.toBe('none');
    expect(cell.lastPracticedDay).toBe('2026-01-15');
  });

  it('scores a sloppy pass lower without misreporting it as a failure', () => {
    recorder.start();
    bus.startAttempt(0);

    // Every note 90 ms late: audible drag, but still a real attempt.
    for (const note of timeline.notes) {
      clock = note.timeMs + 90;
      const code = codeForNote(note.note, keyboard.getBaseNote());
      target.fire('keydown', keyEvent(code));
      clock += 150;
      target.fire('keyup', keyEvent(code));
    }

    recorder.stop();
    const result = scoreAttempt(timeline, recorder.captured());

    // Found every note, but the timing cost it.
    expect(result.accuracy).toBe(100);
    expect(result.counts.perfect).toBe(0);
    expect(result.grade).not.toBe('S');
  });

  it('treats skipped notes as misses, not as a crash', () => {
    recorder.start();
    bus.startAttempt(0);

    // Play only the first half of the scale, then stop.
    for (const note of timeline.notes.slice(0, 4)) {
      clock = note.timeMs;
      const code = codeForNote(note.note, keyboard.getBaseNote());
      target.fire('keydown', keyEvent(code));
      clock = note.timeMs + 150;
      target.fire('keyup', keyEvent(code));
    }

    recorder.stop();
    const result = scoreAttempt(timeline, recorder.captured());

    expect(result.counts.miss).toBe(timeline.notes.length - 4);
    expect(result.accuracy).toBeLessThan(100);
    expect(Number.isFinite(result.composite)).toBe(true);
  });

  it('penalises extra notes as ghosts without inflating the miss count', () => {
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();

    // One stray note between the expected ones.
    clock = timeline.firstNoteMs + 20;
    target.fire('keydown', keyEvent('KeyS')); // C#4, not in C major
    clock += 50;
    target.fire('keyup', keyEvent('KeyS'));

    recorder.stop();
    const result = scoreAttempt(timeline, recorder.captured());

    expect(result.ghostCount).toBe(1);
    expect(result.counts.miss).toBe(0);
    expect(result.accuracy).toBe(100);
  });

  it('ignores the sustain pedal for onset matching', () => {
    // A held pedal blurs release, not attack.
    recorder.start();
    bus.startAttempt(0);

    clock = 0;
    target.fire('keydown', keyEvent('Space'));
    playPerfectly();

    recorder.stop();
    const result = scoreAttempt(timeline, recorder.captured());

    expect(result.grade).toBe('S');
    expect(recorder.captured().some((e) => e.kind === 'sustain')).toBe(true);
  });

  it('rebases every captured event onto the attempt clock', () => {
    // The attempt starts at an arbitrary wall-clock moment; scoring must see
    // times measured from zero.
    recorder.start();
    clock = 123_456;
    bus.startAttempt(123_456);

    const first = timeline.notes[0];
    if (first === undefined) throw new Error('timeline is empty');

    clock = 123_456 + first.timeMs;
    target.fire('keydown', keyEvent(codeForNote(first.note, 60)));
    recorder.stop();

    expect(recorder.captured()[0]?.time).toBe(first.timeMs);
  });

  /* ---------------------------------------------------------------------- */
  /* Ghost replay round trip                                                 */
  /* ---------------------------------------------------------------------- */

  describe('archive round trip into a ghost', () => {
    /**
     * The other half of the vertical slice: an attempt that has been archived
     * must come back out of the archive as the same performance.
     *
     * This is what ghost replay depends on end to end — bus, recorder, SMF
     * writer, SMF reader, ghost builder — with no React, no hardware and no
     * Web Audio.
     */
    function archiveAPerfectRun(): Uint8Array {
      recorder.start();
      bus.startAttempt(0);
      playPerfectly();
      recorder.stop();
      bus.endAttempt();

      return writeSmf(closeDanglingNotes(recorder.captured(), timeline.totalMs), {
        bpm: instance.bpm,
        trackName: instance.label,
        description: 'Szopenator scaleRunner',
      });
    }

    it('recovers one ghost note per note played', () => {
      const ghost = toGhostNotes(readSmf(archiveAPerfectRun())?.events ?? []);
      expect(ghost.notes).toHaveLength(timeline.notes.length);
    });

    it('recovers the exact pitches that were played', () => {
      const ghost = toGhostNotes(readSmf(archiveAPerfectRun())?.events ?? []);
      expect(ghost.notes.map((n) => n.note)).toEqual(timeline.notes.map((n) => n.note));
    });

    it('recovers onsets to within a tick of the archive grid', () => {
      // The archive quantises to 480 ticks per quarter; at 60 bpm that is about
      // 2 ms, which is far inside the 35 ms "perfect" window.
      const ghost = toGhostNotes(readSmf(archiveAPerfectRun())?.events ?? []);
      const tickMs = 60_000 / instance.bpm / 480;

      for (const [index, expected] of timeline.notes.entries()) {
        expect(ghost.notes[index]?.timeMs ?? 0).toBeCloseTo(expected.timeMs, -Math.log10(tickMs));
      }
    });

    it('recovers the tempo the attempt was played at', () => {
      expect(readSmf(archiveAPerfectRun())?.initialBpm).toBeCloseTo(instance.bpm, 2);
    });

    it('recovers note durations rather than assuming them', () => {
      const ghost = toGhostNotes(readSmf(archiveAPerfectRun())?.events ?? []);
      // Every key was held 200 ms, and every release was captured.
      for (const note of ghost.notes) {
        expect(note.releaseAssumed).toBe(false);
        expect(note.durationMs).toBeCloseTo(200, 0);
      }
    });

    it('re-scores a replayed attempt to the same grade it earned', () => {
      // The strongest possible statement that the archive is faithful: the
      // events read back score identically to the events that were played.
      const bytes = archiveAPerfectRun();
      // Scored after the run, from the same capture the file was written from.
      const live = scoreAttempt(timeline, recorder.captured());
      const replayed = scoreAttempt(timeline, readSmf(bytes)?.events ?? []);

      expect(replayed.grade).toBe('S');
      expect(replayed.accuracy).toBe(100);
      expect(replayed.counts.miss).toBe(0);
      expect(live.grade).toBe(replayed.grade);
    });

    it('applies the latency offset when re-scoring a replay, exactly as live', () => {
      // Scoring must never silently skip the offset on the replay path, or a
      // ghost would be judged by different rules than the attempt that made it.
      const bytes = archiveAPerfectRun();
      const events = readSmf(bytes)?.events ?? [];

      const uncorrected = scoreAttempt(timeline, events);
      const corrected = scoreAttempt(timeline, events, { inputLatencyOffsetMs: 100 });

      expect(corrected.composite).toBeLessThan(uncorrected.composite);
    });

    it('carries no fingering through the archive', () => {
      // MIDI cannot report which finger pressed a key, and neither can a file.
      const ghost = toGhostNotes(readSmf(archiveAPerfectRun())?.events ?? []);
      for (const note of ghost.notes) expect(note).not.toHaveProperty('finger');
    });

    it('survives an archived attempt that was truncated on disk', () => {
      const bytes = archiveAPerfectRun();
      const torn = bytes.slice(0, Math.floor(bytes.length * 0.6));

      // Fewer notes, no exception: a partial ghost beats a crashed drill screen.
      const smf = readSmf(torn);
      expect(smf).not.toBeNull();
      expect(() => toGhostNotes(smf?.events ?? [])).not.toThrow();
    });
  });
});

/**
 * The same vertical slice, on a blues scale.
 *
 * The point is that *nothing below the timeline changes*. The lane, the live
 * scorer, `scoreAttempt`, the recorder and the SMF writer are all identical; only
 * the notes on the timeline differ. That is the whole claim being made by
 * threading `scaleType` through rather than building a second pipeline, and it is
 * worth asserting directly rather than inferring from the major-scale run above.
 */
describe('the blues scale runs the same loop', () => {
  const instance = makeInstance({
    tonic: 0,
    hand: 'right',
    bpm: 60,
    subdivision: 'quarter',
    drillId: BLUES_SCALE_ID,
  });

  const timeline = buildTimeline(
    scaleExercise({
      startNote: 60 + instance.tonic,
      hand: instance.hand,
      bpm: instance.bpm,
      subdivision: instance.subdivision,
      scaleType: instance.scaleType,
      direction: 'upDown',
      countOffBeats: 4,
    })
  );

  let clock = 0;
  let bus: InputBus;
  let keyboard: VirtualKeyboard;
  let recorder: AttemptRecorder;
  let scorer: LiveScorer;
  let target: StubTarget;

  beforeEach(() => {
    clock = 0;
    bus = new InputBus({ clock: () => clock });
    keyboard = new VirtualKeyboard({ bus, baseNote: 60 });
    recorder = new AttemptRecorder(bus);
    scorer = new LiveScorer(timeline);
    target = new StubTarget();
    keyboard.attach(target);

    bus.subscribe(({ event }) => {
      scorer.handleEvent(event);
    });
  });

  function playPerfectly(): void {
    for (const note of timeline.notes) {
      clock = note.timeMs;
      const code = codeForNote(note.note, keyboard.getBaseNote());
      target.fire('keydown', keyEvent(code));
      clock = note.timeMs + 200;
      target.fire('keyup', keyEvent(code));
    }
  }

  it('puts the blues scale on the timeline, flattened fifth included', () => {
    expect(timeline.notes.map((n) => n.note)).toEqual(scaleNotesUpDown(60, 'blues', 1));
    // Gb, the blue note. Its absence would make this a minor pentatonic run.
    expect(timeline.notes.map((n) => n.note)).toContain(66);
  });

  it('prescribes no fingering, rather than inventing one', () => {
    // `core/fingering` covers the 12 major scales only. Hard rule 4 forbids
    // filling the gap with plausible-looking numbers.
    expect(timeline.notes.every((n) => n.finger === null)).toBe(true);
    expect(timeline.notes.every((n) => !n.isCrossing)).toBe(true);
  });

  it('grades a clean blues pass S through the unchanged scorer', () => {
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    recorder.stop();
    bus.endAttempt();

    const result = scoreAttempt(timeline, recorder.captured());

    expect(result.accuracy).toBe(100);
    expect(result.counts.miss).toBe(0);
    expect(result.grade).toBe('S');
  });

  it('keeps the live counters agreeing with the final score', () => {
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    scorer.finish();
    recorder.stop();

    const final = scoreAttempt(timeline, recorder.captured());
    expect(scorer.getState().hitCount).toBe(timeline.notes.length);
    expect(scorer.getState().maxCombo).toBe(final.maxCombo);
  });

  it('writes the attempt to its own mastery cell, not the major scale one', () => {
    /*
     * The failure this guards is silent in both directions. A blues run filed
     * under `scaleRunner:0:right` would award C major's star, inflate its rolling
     * mean and — because ghost replay is keyed off the personal-best record for a
     * cell — replace C major's ghost with a blues run.
     */
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    recorder.stop();

    const result = scoreAttempt(timeline, recorder.captured());
    const cell = recordAttempt(
      emptyCell(instance.cellId),
      {
        grade: result.grade,
        bpm: instance.bpm,
        composite: result.composite,
        evenness: result.evenness.score,
      },
      '2026-01-15'
    );

    expect(cell.id).toBe(instance.cellId);
    expect(cell.id).not.toBe(
      makeInstance({ tonic: 0, hand: 'right', bpm: 60, subdivision: 'quarter' }).cellId
    );
    expect(cell.tier).not.toBe('none');
  });

  it('archives and replays exactly as the major scale does', () => {
    recorder.start();
    bus.startAttempt(0);
    playPerfectly();
    recorder.stop();

    const bytes = writeSmf(closeDanglingNotes(recorder.captured(), timeline.totalMs), {
      bpm: instance.bpm,
      trackName: instance.label,
    });
    const ghost = toGhostNotes(readSmf(bytes)?.events ?? []);

    expect(ghost.notes.map((n) => n.note)).toEqual(timeline.notes.map((n) => n.note));
  });
});
