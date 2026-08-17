/**
 * Ghost notes: a past attempt turned into drawable, playable note spans.
 *
 * A recorded attempt is an event *stream* — separate note-ons and note-offs, in
 * arrival order. The lane draws blocks and the replay voice needs an attack and
 * a release, so both want note *spans*. Pairing them is the whole job of this
 * module, and it is fiddly enough to deserve tests: a real performance contains
 * re-struck pitches, notes held past the end, releases with no attack, and
 * sustain-pedal blur.
 *
 * What a ghost is *not*:
 *
 *  - It is not the expected timeline. Ghosts are what the player *did*, not what
 *    they were asked for, which is why they are rendered differently and why
 *    they are never fed to the scorer or the recorder.
 *  - It carries **no fingering**. MIDI cannot report which finger pressed a key,
 *    so a replayed attempt cannot reveal fingering either. There is deliberately
 *    no `finger` field here for a caller to be tempted by.
 *
 * Pure module: events in, spans out. No clock, no audio, no I/O.
 */

import type { MidiNote } from '../theory/pitch';
import type { MidiEvent } from '../scoring/events';

/** How long a note with no matching release is drawn and sounded for. */
export const DEFAULT_GHOST_DURATION_MS = 220;

/** Shortest span produced, so a near-instant tap is still visible and audible. */
export const MIN_GHOST_DURATION_MS = 40;

export interface GhostNote {
  /** Position in the ghost sequence, 0-based, in onset order. */
  readonly index: number;
  readonly note: MidiNote;
  /** Onset in milliseconds from the start of the recorded attempt. */
  readonly timeMs: number;
  /** Milliseconds from onset to release. Always at least `MIN_GHOST_DURATION_MS`. */
  readonly durationMs: number;
  readonly velocity: number;
  /**
   * True when no matching release was found and the duration is assumed.
   * Surfaced so the UI can avoid claiming a length it does not know.
   */
  readonly releaseAssumed: boolean;
}

export interface GhostAttempt {
  readonly notes: readonly GhostNote[];
  /** Sustain-pedal spans, for callers that want to voice the pedal. */
  readonly sustainSpans: readonly { readonly fromMs: number; readonly toMs: number }[];
  /** Onset of the first ghost note, or `null` when there are none. */
  readonly firstNoteMs: number | null;
  /** End of the last ghost note. 0 when there are none. */
  readonly durationMs: number;
}

export interface GhostOptions {
  /** Duration assumed for a note with no release. */
  readonly defaultDurationMs?: number;
  /**
   * End of the attempt in milliseconds. A note still held at this point is
   * closed here rather than given the default duration, which is what actually
   * happened: the player was still holding it when the drill stopped.
   */
  readonly endMs?: number;
}

/**
 * Pairs note-ons with note-offs into ghost spans.
 *
 * Pairing is per pitch and first-in-first-out, which is the only interpretation
 * a MIDI stream supports: the events carry no voice id, so a release can only be
 * matched to the oldest unreleased attack of the same pitch. For a re-struck
 * note this is also the musically correct reading.
 *
 * Events are sorted by time first, so a caller may pass a stream in any order —
 * including one read back from a format-1 file where two tracks were merged.
 * Ordering within a timestamp is preserved, so a note-off written before a
 * note-on at the same instant still closes the earlier note rather than the one
 * being struck.
 */
export function toGhostNotes(
  events: readonly MidiEvent[],
  options: GhostOptions = {}
): GhostAttempt {
  const defaultDuration = options.defaultDurationMs ?? DEFAULT_GHOST_DURATION_MS;

  // Stable sort by time: `sort` is stable in every current engine and the spec
  // requires it, so equal timestamps keep their arrival order.
  const ordered = [...events].sort((a, b) => a.time - b.time);

  /** Open attacks per pitch, oldest first. */
  const open = new Map<MidiNote, { timeMs: number; velocity: number }[]>();
  const spans: Omit<GhostNote, 'index'>[] = [];

  const sustainSpans: { fromMs: number; toMs: number }[] = [];
  let sustainFrom: number | null = null;

  for (const event of ordered) {
    switch (event.kind) {
      case 'noteOn': {
        const queue = open.get(event.note) ?? [];
        queue.push({ timeMs: event.time, velocity: event.velocity });
        open.set(event.note, queue);
        break;
      }

      case 'noteOff': {
        const queue = open.get(event.note);
        // A release with no attack is not an error worth reporting: it is what
        // you get when an attempt starts with a key already held down.
        if (queue === undefined || queue.length === 0) break;

        const attack = queue.shift();
        if (attack === undefined) break;

        spans.push({
          note: event.note,
          timeMs: attack.timeMs,
          durationMs: Math.max(MIN_GHOST_DURATION_MS, event.time - attack.timeMs),
          velocity: attack.velocity,
          releaseAssumed: false,
        });
        break;
      }

      case 'sustain': {
        if (event.down) {
          // A second press with no release in between is not a new span.
          sustainFrom ??= event.time;
        } else if (sustainFrom !== null) {
          sustainSpans.push({ fromMs: sustainFrom, toMs: event.time });
          sustainFrom = null;
        }
        break;
      }
    }
  }

  // Notes still held when the recording ended. Holding the last note of a scale
  // is completely normal, so these are kept rather than dropped.
  for (const [note, queue] of open) {
    for (const attack of queue) {
      const assumedEnd =
        options.endMs === undefined
          ? attack.timeMs + defaultDuration
          : Math.max(attack.timeMs + MIN_GHOST_DURATION_MS, options.endMs);

      spans.push({
        note,
        timeMs: attack.timeMs,
        durationMs: Math.max(MIN_GHOST_DURATION_MS, assumedEnd - attack.timeMs),
        velocity: attack.velocity,
        releaseAssumed: true,
      });
    }
  }

  if (sustainFrom !== null) {
    sustainSpans.push({
      fromMs: sustainFrom,
      toMs: Math.max(sustainFrom, options.endMs ?? sustainFrom),
    });
  }

  // Sorted by onset, then by pitch so a chord is deterministic. Indices are
  // assigned after sorting, so a ghost's index always matches its draw order.
  spans.sort((a, b) => (a.timeMs === b.timeMs ? a.note - b.note : a.timeMs - b.timeMs));

  const notes: GhostNote[] = spans.map((span, index) => ({ index, ...span }));

  return {
    notes,
    sustainSpans,
    firstNoteMs: notes[0]?.timeMs ?? null,
    durationMs: notes.reduce((max, n) => Math.max(max, n.timeMs + n.durationMs), 0),
  };
}

/**
 * Shifts a ghost attempt so its first note lands at `targetMs`.
 *
 * Needed because a ghost and the drill it is shown against do not necessarily
 * share a time origin: the count-off length is a *setting*, so a personal best
 * recorded with a four-beat count-off would sit a bar early against a drill with
 * a two-beat one. Aligning on the first note rather than on time zero makes the
 * comparison musical instead of clerical.
 *
 * Returns the attempt unchanged when it has no notes to align.
 */
export function alignGhostToFirstNote(attempt: GhostAttempt, targetMs: number): GhostAttempt {
  if (attempt.firstNoteMs === null) return attempt;

  const shift = targetMs - attempt.firstNoteMs;
  if (shift === 0) return attempt;

  return {
    notes: attempt.notes.map((n) => ({ ...n, timeMs: n.timeMs + shift })),
    sustainSpans: attempt.sustainSpans.map((s) => ({
      fromMs: s.fromMs + shift,
      toMs: s.toMs + shift,
    })),
    firstNoteMs: targetMs,
    durationMs: attempt.durationMs + shift,
  };
}

/**
 * Ghost notes whose span overlaps a time window.
 *
 * Used for lane culling. Overlap rather than onset-inside-window, or a long note
 * would vanish the moment its onset scrolled off the top of the window while its
 * block was still on screen.
 */
export function ghostNotesInWindow(
  attempt: GhostAttempt,
  fromMs: number,
  toMs: number
): readonly GhostNote[] {
  return attempt.notes.filter((n) => n.timeMs + n.durationMs >= fromMs && n.timeMs <= toMs);
}

/**
 * Ghost notes due to sound within a window, for scheduling playback.
 *
 * Onset-based, unlike the lane's culling: a voice is triggered by its attack, so
 * a note whose attack has already passed must not be re-triggered.
 */
export function ghostOnsetsInWindow(
  attempt: GhostAttempt,
  fromMs: number,
  toMs: number
): readonly GhostNote[] {
  return attempt.notes.filter((n) => n.timeMs >= fromMs && n.timeMs < toMs);
}
