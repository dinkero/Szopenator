/**
 * MIDI wire-format parsing.
 *
 * Deliberately separated from `MidiEngine` so that the byte-level rules — which
 * are the part most likely to be subtly wrong — can be unit tested without a
 * `MIDIAccess` object, a browser, or a piano. The engine below is then a thin
 * wrapper that only does plumbing.
 *
 * This module is pure, but it does not live in `src/core/`: it knows about the
 * MIDI transport, which is a `midi/` concern. It imports the `MidiEvent` union
 * from `core/scoring` because that union is the contract every layer above
 * agrees on — the virtual keyboard, the P-145 and a replayed archive file all
 * produce the same shape.
 */

import { pitchClassName, pitchClassOf, octaveOf, type Spelling } from '../core/theory/pitch';
import type { MidiEvent } from '../core/scoring/events';

/** Status byte high nibbles, with the channel masked off. */
export const MIDI_STATUS = {
  noteOff: 0x80,
  noteOn: 0x90,
  polyAftertouch: 0xa0,
  controlChange: 0xb0,
  programChange: 0xc0,
  channelAftertouch: 0xd0,
  pitchBend: 0xe0,
  system: 0xf0,
} as const;

/** Controller number for the sustain pedal. The P-145 sends this and nothing else. */
export const CC_SUSTAIN = 64;

/**
 * Value at or above which the sustain pedal counts as down.
 *
 * The MIDI spec puts the switch point at 64. The P-145's pedal is a simple
 * on/off switch that sends 0 and 127, but half-pedal-capable units sweep the
 * whole range, so the threshold is applied rather than testing for 127.
 */
export const SUSTAIN_THRESHOLD = 64;

/** A raw message as received, kept for the debug monitor. */
export interface RawMidiMessage {
  /** Monotonically increasing id so React lists have a stable key. */
  readonly id: number;
  readonly bytes: readonly number[];
  /** Timestamp on the same monotonic clock the engine reports events on. */
  readonly timeMs: number;
  /** Human-readable decode, e.g. `Note On  C4 vel 100 ch 1`. */
  readonly description: string;
  /** Port id the message arrived on. */
  readonly portId: string;
}

/** Channel voice message split into its parts. */
export interface ChannelMessage {
  /** Status high nibble, e.g. `0x90`. */
  readonly status: number;
  /** Zero-based channel, 0–15. */
  readonly channel: number;
  readonly data1: number;
  readonly data2: number;
}

/**
 * Splits a channel-voice message. Returns `null` for system messages (`0xF_`),
 * for anything that is not a status byte, or when the message is too short for
 * its own type — a truncated message is a transport fault, not a note.
 */
export function parseChannelMessage(bytes: readonly number[]): ChannelMessage | null {
  const statusByte = bytes[0];
  if (statusByte === undefined) return null;

  // A status byte always has the top bit set. Running status (a data byte
  // arriving with no status) is not produced by USB-MIDI packets, so anything
  // else here is malformed rather than something to reconstruct.
  if ((statusByte & 0x80) === 0) return null;

  const status = statusByte & 0xf0;
  if (status === MIDI_STATUS.system) return null;

  const channel = statusByte & 0x0f;

  // Program change and channel aftertouch carry one data byte; everything else
  // in the channel-voice range carries two.
  const oneByteMessage =
    status === MIDI_STATUS.programChange || status === MIDI_STATUS.channelAftertouch;
  const required = oneByteMessage ? 2 : 3;
  if (bytes.length < required) return null;

  return {
    status,
    channel,
    data1: bytes[1] ?? 0,
    data2: oneByteMessage ? 0 : (bytes[2] ?? 0),
  };
}

/**
 * Normalises a raw MIDI message into the app's `MidiEvent` union.
 *
 * Returns `null` for messages the game does not model (aftertouch, pitch bend,
 * program change, every CC except sustain, and all system messages). Dropping
 * them here rather than downstream keeps the scoring input clean.
 *
 * Two behaviours worth knowing about:
 *
 *  - **Note On with velocity 0 is a Note Off.** This is the MIDI spec and it is
 *    what most keyboards actually send when a key is released, including many
 *    class-compliant digital pianos. Missing this would leave every note stuck
 *    on and make the on-screen keyboard fill up solid.
 *  - **Channel is discarded.** The drill is single-instrument and the P-145
 *    transmits on channel 1; merging channels means a multi-channel controller
 *    cannot silently drop notes.
 *
 * `timeMs` is passed in rather than read from a clock, so a replayed or
 * synthetic stream parses identically to a live one.
 */
export function parseMidiMessage(bytes: readonly number[], timeMs: number): MidiEvent | null {
  const message = parseChannelMessage(bytes);
  if (message === null) return null;

  switch (message.status) {
    case MIDI_STATUS.noteOn:
      // Velocity 0 means release, not a silent note.
      return message.data2 === 0
        ? { kind: 'noteOff', note: message.data1, time: timeMs }
        : { kind: 'noteOn', note: message.data1, velocity: message.data2, time: timeMs };

    case MIDI_STATUS.noteOff:
      return { kind: 'noteOff', note: message.data1, time: timeMs };

    case MIDI_STATUS.controlChange:
      if (message.data1 !== CC_SUSTAIN) return null;
      return { kind: 'sustain', down: message.data2 >= SUSTAIN_THRESHOLD, time: timeMs };

    default:
      return null;
  }
}

const STATUS_LABELS: Readonly<Record<number, string>> = {
  [MIDI_STATUS.noteOff]: 'Note Off',
  [MIDI_STATUS.noteOn]: 'Note On',
  [MIDI_STATUS.polyAftertouch]: 'Poly AT',
  [MIDI_STATUS.controlChange]: 'CC',
  [MIDI_STATUS.programChange]: 'Program',
  [MIDI_STATUS.channelAftertouch]: 'Chan AT',
  [MIDI_STATUS.pitchBend]: 'Pitch Bend',
};

/** Formats bytes as lowercase hex, for the monitor's raw column. */
export function formatMidiBytes(bytes: readonly number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');
}

/**
 * Human-readable decode of a message, for the debug monitor.
 *
 * The spelling is an explicit parameter with no clever defaulting: this is a
 * raw-data view, so it uses sharps to match what a DAW's event list shows,
 * but the caller still has to say so.
 */
export function describeMidiMessage(bytes: readonly number[], spelling: Spelling = 'sharp'): string {
  const message = parseChannelMessage(bytes);
  if (message === null) {
    const first = bytes[0];
    if (first !== undefined && (first & 0xf0) === MIDI_STATUS.system) {
      return `System 0x${first.toString(16)}`;
    }
    return `Unhandled ${formatMidiBytes(bytes)}`;
  }

  const channel = message.channel + 1;
  const label = STATUS_LABELS[message.status] ?? `0x${message.status.toString(16)}`;

  if (message.status === MIDI_STATUS.noteOn && message.data2 === 0) {
    // Show what it means, not just what it says, or the monitor is misleading.
    return `Note Off ${noteLabel(message.data1, spelling)} (vel 0) ch ${channel}`;
  }

  if (message.status === MIDI_STATUS.noteOn || message.status === MIDI_STATUS.noteOff) {
    return `${label} ${noteLabel(message.data1, spelling)} vel ${message.data2} ch ${channel}`;
  }

  if (message.status === MIDI_STATUS.controlChange) {
    const name = message.data1 === CC_SUSTAIN ? 'Sustain' : `CC${message.data1}`;
    const state =
      message.data1 === CC_SUSTAIN
        ? message.data2 >= SUSTAIN_THRESHOLD
          ? ' (down)'
          : ' (up)'
        : '';
    return `${name} ${message.data2}${state} ch ${channel}`;
  }

  return `${label} ${message.data1} ${message.data2} ch ${channel}`;
}

/** `C#4 (61)` — name plus number, because the number is what the monitor is for. */
function noteLabel(note: number, spelling: Spelling): string {
  return `${pitchClassName(pitchClassOf(note), spelling)}${octaveOf(note)} (${note})`;
}
