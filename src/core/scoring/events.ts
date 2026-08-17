/**
 * Normalised MIDI events.
 *
 * This type lives in `core/` on purpose. The scoring engine consumes a plain
 * `MidiEvent[]` and nothing else, which means:
 *
 *  - synthetic event streams can drive unit tests with no hardware attached,
 *  - a recorded attempt read back from the MIDI archive can be re-scored,
 *  - the virtual keyboard and the real piano are indistinguishable downstream.
 *
 * `time` is milliseconds on a monotonic clock, measured from the start of the
 * attempt. `core/` never reads a clock itself; whoever captures the events
 * subtracts the attempt start and passes plain numbers in.
 */

import type { MidiNote } from '../theory/pitch';

export type MidiEvent =
  | { readonly kind: 'noteOn'; readonly note: MidiNote; readonly velocity: number; readonly time: number }
  | { readonly kind: 'noteOff'; readonly note: MidiNote; readonly time: number }
  | { readonly kind: 'sustain'; readonly down: boolean; readonly time: number };

/** Narrows to note-on events, in time order. */
export function noteOnEvents(events: readonly MidiEvent[]): Extract<MidiEvent, { kind: 'noteOn' }>[] {
  return events
    .filter((e): e is Extract<MidiEvent, { kind: 'noteOn' }> => e.kind === 'noteOn')
    .sort((a, b) => a.time - b.time);
}

/**
 * Builds a note-on event. Velocity 0 is *not* special-cased here: the MIDI
 * layer is responsible for translating a zero-velocity note-on into a note-off
 * before events reach scoring.
 */
export function noteOn(note: MidiNote, time: number, velocity = 80): MidiEvent {
  return { kind: 'noteOn', note, velocity, time };
}

/** Builds a note-off event. */
export function noteOff(note: MidiNote, time: number): MidiEvent {
  return { kind: 'noteOff', note, time };
}

/** Builds a sustain-pedal event. */
export function sustain(down: boolean, time: number): MidiEvent {
  return { kind: 'sustain', down, time };
}
