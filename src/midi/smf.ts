/**
 * Standard MIDI File writer.
 *
 * Every attempt is archived as a `.mid` so the player can open their own
 * practice in FL Studio — the digital version of the "record yourself and
 * listen" advice that drives the whole evenness goal. That makes file-format
 * correctness a real requirement, not a nice-to-have: a file FL Studio refuses
 * to open is a silently broken feature.
 *
 * Format 0 (a single track) is written deliberately. The drill is one
 * instrument, and format 0 is the most universally supported variant.
 *
 * Timebase: 480 ticks per quarter note, with a tempo meta event so the archived
 * file lands on the DAW's grid at the bpm the drill was played at. The player is
 * an FL Studio user; a file that imports at 120 bpm when the drill was at 80
 * would put every note off the grid and make the recording useless for review.
 */

import type { MidiEvent } from '../core/scoring/events';

/** Ticks per quarter note. 480 is the DAW-conventional value and divides cleanly. */
export const TICKS_PER_QUARTER = 480;

/** Default release velocity written for note-off events. */
const NOTE_OFF_VELOCITY = 64;

/**
 * Encodes a number as a MIDI variable-length quantity.
 *
 * Seven bits per byte, high bit set on all but the last. Delta times use this
 * encoding, which is why a long gap between notes costs more than one byte.
 */
export function encodeVariableLength(value: number): number[] {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Variable-length values must be non-negative integers, got ${value}`);
  }

  const bytes = [value & 0x7f];
  let remaining = value >> 7;

  while (remaining > 0) {
    bytes.unshift((remaining & 0x7f) | 0x80);
    remaining >>= 7;
  }

  return bytes;
}

/** Big-endian 32-bit integer. */
function uint32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

/** Big-endian 16-bit integer. */
function uint16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

/**
 * ASCII bytes for a meta-event string.
 *
 * Indexed rather than spread because this must produce UTF-16 code units, one
 * byte per unit, masked to 7-bit ASCII — a MIDI meta event has no encoding for
 * anything else. Grapheme-aware iteration would be wrong here, not safer.
 */
function asciiBytes(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    bytes.push(text.charCodeAt(i) & 0x7f);
  }
  return bytes;
}

/** Clamps a value into the 7-bit MIDI data range. */
function clamp7bit(value: number): number {
  return Math.min(127, Math.max(0, Math.round(value)));
}

/** One event placed on the tick grid, ready to serialise. */
interface TickEvent {
  readonly tick: number;
  /** Status and data bytes, without the delta time. */
  readonly bytes: readonly number[];
  /**
   * Tie-break for events on the same tick. Note-offs sort before note-ons so a
   * repeated pitch does not read as an overlapping double-stop in the DAW.
   */
  readonly order: number;
}

export interface SmfOptions {
  readonly bpm: number;
  /** Track name written as a meta event; shows up in the DAW's track header. */
  readonly trackName?: string;
  /** Free-text meta event, used to stamp the grade and score onto the file. */
  readonly description?: string;
  readonly ticksPerQuarter?: number;
}

/**
 * Converts milliseconds to ticks at a given tempo.
 *
 * Rounded rather than truncated so a note lands on the nearest tick instead of
 * consistently early — a systematic 1-tick bias would show up as the whole
 * performance sitting behind the grid.
 */
export function msToTicks(ms: number, bpm: number, ticksPerQuarter = TICKS_PER_QUARTER): number {
  const msPerQuarter = 60_000 / bpm;
  return Math.max(0, Math.round((ms / msPerQuarter) * ticksPerQuarter));
}

/**
 * Writes a Standard MIDI File from a normalised event stream.
 *
 * Events may arrive in any order; they are sorted onto the tick grid here. The
 * timestamps are attempt-relative milliseconds, exactly as scoring consumes
 * them, so the archived file and the score always describe the same performance.
 */
export function writeSmf(events: readonly MidiEvent[], options: SmfOptions): Uint8Array {
  const { bpm } = options;
  if (bpm <= 0) throw new Error(`bpm must be positive, got ${bpm}`);

  const ticksPerQuarter = options.ticksPerQuarter ?? TICKS_PER_QUARTER;
  const toTicks = (ms: number): number => msToTicks(ms, bpm, ticksPerQuarter);

  const trackEvents: TickEvent[] = [];

  // Tempo meta event, so the file opens on the grid at the drill's tempo.
  const microsecondsPerQuarter = Math.round(60_000_000 / bpm);
  trackEvents.push({
    tick: 0,
    order: -3,
    bytes: [
      0xff,
      0x51,
      0x03,
      (microsecondsPerQuarter >> 16) & 0xff,
      (microsecondsPerQuarter >> 8) & 0xff,
      microsecondsPerQuarter & 0xff,
    ],
  });

  // 4/4 time signature: the drills are all in 4/4 with a one-bar count-off.
  trackEvents.push({
    tick: 0,
    order: -2,
    bytes: [0xff, 0x58, 0x04, 0x04, 0x02, 24, 8],
  });

  if (options.trackName !== undefined) {
    const name = asciiBytes(options.trackName);
    trackEvents.push({
      tick: 0,
      order: -1,
      bytes: [0xff, 0x03, ...encodeVariableLength(name.length), ...name],
    });
  }

  if (options.description !== undefined) {
    const text = asciiBytes(options.description);
    trackEvents.push({
      tick: 0,
      order: -1,
      bytes: [0xff, 0x01, ...encodeVariableLength(text.length), ...text],
    });
  }

  for (const event of events) {
    const tick = toTicks(event.time);

    switch (event.kind) {
      case 'noteOn':
        trackEvents.push({
          tick,
          order: 1,
          bytes: [0x90, clamp7bit(event.note), clamp7bit(event.velocity)],
        });
        break;

      case 'noteOff':
        trackEvents.push({
          tick,
          // Before note-ons on the same tick, so a repeated pitch reads as two
          // separate notes rather than one overlapping blur.
          order: 0,
          bytes: [0x80, clamp7bit(event.note), NOTE_OFF_VELOCITY],
        });
        break;

      case 'sustain':
        trackEvents.push({
          tick,
          order: 0,
          bytes: [0xb0, 64, event.down ? 127 : 0],
        });
        break;
    }
  }

  // Stable sort by tick, then by the note-off-first ordering rule.
  trackEvents.sort((a, b) => (a.tick === b.tick ? a.order - b.order : a.tick - b.tick));

  const trackData: number[] = [];
  let lastTick = 0;

  for (const event of trackEvents) {
    // Delta times are relative to the previous event, which is what makes the
    // ordering above matter for correctness rather than just tidiness.
    trackData.push(...encodeVariableLength(event.tick - lastTick), ...event.bytes);
    lastTick = event.tick;
  }

  // End of track. Required; some hosts reject a file without it.
  trackData.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    ...asciiBytes('MThd'),
    ...uint32(6),
    ...uint16(0), // format 0: single track
    ...uint16(1), // one track
    ...uint16(ticksPerQuarter),
  ];

  const track = [...asciiBytes('MTrk'), ...uint32(trackData.length), ...trackData];

  return new Uint8Array([...header, ...track]);
}

/**
 * Synthesises note-offs for notes still held at the end of an attempt.
 *
 * A player holding the last note of a scale when the drill ends is normal, and
 * without this the archived file would contain a note that never releases —
 * which most DAWs render as a note of zero length or one that rings forever.
 */
export function closeDanglingNotes(
  events: readonly MidiEvent[],
  endTimeMs: number
): MidiEvent[] {
  const held = new Map<number, number>();

  for (const event of events) {
    if (event.kind === 'noteOn') held.set(event.note, event.time);
    else if (event.kind === 'noteOff') held.delete(event.note);
  }

  if (held.size === 0) return [...events];

  const closers: MidiEvent[] = [...held.keys()]
    .sort((a, b) => a - b)
    .map((note) => ({
      kind: 'noteOff' as const,
      note,
      // Never before the note-on that opened it, even if the caller passed an
      // end time that precedes the last note.
      time: Math.max(endTimeMs, held.get(note) ?? 0),
    }));

  return [...events, ...closers];
}
