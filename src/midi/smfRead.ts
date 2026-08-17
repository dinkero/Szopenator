/**
 * Standard MIDI File reader.
 *
 * The counterpart to `smf.ts`. Every attempt is archived as a `.mid`, and ghost
 * replay needs those bytes turned back into the same `MidiEvent[]` the scorer
 * consumed, on the same attempt-relative millisecond timeline.
 *
 * Three things make this harder than reversing the writer:
 *
 *  1. **The file may not have come from the writer.** The archive is explicitly
 *     a "open it in FL Studio" feature, so a file can come back having been
 *     round-tripped through a DAW. That means running status, format 1, tempo
 *     changes mid-file, SMPTE timing and unknown chunks all have to be handled
 *     even though this app never writes them.
 *  2. **Timing is indirect.** Delta times are in ticks; converting to
 *     milliseconds needs the whole tempo map, and in format 1 the tempo lives in
 *     a different track from the notes. So parsing is two passes: collect raw
 *     (tick, bytes) events and tempo changes first, convert afterwards.
 *  3. **It must never throw at the UI.** A truncated or hand-edited file is a
 *     reason to show fewer ghost notes, never a reason to crash the drill
 *     screen. Recoverable problems are collected as `warnings` and parsing
 *     continues; only "this is not a MIDI file at all" returns `null`.
 *
 * Byte-level semantics for live messages — note-on with velocity 0 meaning
 * note-off, CC64 as sustain, everything else discarded — are *not* reimplemented
 * here. Each channel message is handed to `parseMidiMessage` from `parse.ts`, so
 * a replayed file and the P-145 cannot disagree about what a byte means.
 *
 * Pure module: bytes in, events out, no I/O and no clock.
 */

import type { MidiEvent } from '../core/scoring/events';
import { parseMidiMessage } from './parse';

/** 120 bpm, the tempo the spec says to assume when a file declares none. */
export const DEFAULT_MICROSECONDS_PER_QUARTER = 500_000;

/** Meta-event type numbers this reader cares about. */
const META = {
  text: 0x01,
  trackName: 0x03,
  endOfTrack: 0x2f,
  setTempo: 0x51,
} as const;

/**
 * How a file measures time.
 *
 * Metrical timing (ticks per quarter note) is what the writer produces and what
 * every DAW uses for music. SMPTE timing exists for video work; it is handled
 * because ignoring it would silently misplace every note of such a file rather
 * than failing honestly.
 */
export type SmfDivision =
  | { readonly kind: 'ticksPerQuarter'; readonly ticksPerQuarter: number }
  | {
      readonly kind: 'smpte';
      readonly framesPerSecond: number;
      readonly ticksPerFrame: number;
      readonly ticksPerSecond: number;
    };

export interface TempoChange {
  readonly tick: number;
  readonly microsecondsPerQuarter: number;
  readonly bpm: number;
}

export interface SmfFile {
  /** 0 (single track), 1 (parallel tracks) or 2 (independent patterns). */
  readonly format: number;
  /** Track count declared in the header. */
  readonly declaredTrackCount: number;
  /** Track chunks actually found, which may be fewer if the file is truncated. */
  readonly parsedTrackCount: number;
  readonly division: SmfDivision;
  /** Tempo changes in tick order. Empty when the file declares no tempo. */
  readonly tempoChanges: readonly TempoChange[];
  /** Tempo in force at tick 0, defaulting to 120 bpm. */
  readonly initialBpm: number;
  /** First track-name meta event, if any. */
  readonly trackName: string | null;
  /** First text meta event — where the writer stamps grade and score. */
  readonly description: string | null;
  /** Every event the game models, in time order, in milliseconds from tick 0. */
  readonly events: readonly MidiEvent[];
  /** Time of the last event, in milliseconds. 0 for an empty file. */
  readonly durationMs: number;
  /**
   * Recoverable problems, in the order they were found. A non-empty list still
   * means the events are usable; it means the file was not pristine.
   */
  readonly warnings: readonly string[];
}

/** One event as it sits in the file, before the tempo map is known. */
interface RawEvent {
  readonly tick: number;
  readonly bytes: readonly number[];
  /** Track index then position within the track, to keep sorting deterministic. */
  readonly track: number;
  readonly sequence: number;
}

interface TrackParse {
  readonly raw: RawEvent[];
  readonly tempos: TempoChange[];
  readonly trackName: string | null;
  readonly description: string | null;
  readonly endOfTrackSeen: boolean;
  readonly warnings: string[];
}

/* -------------------------------------------------------------------------- */
/* Primitive readers                                                          */
/* -------------------------------------------------------------------------- */

function byteAt(bytes: Uint8Array, offset: number): number {
  return bytes[offset] ?? 0;
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return (byteAt(bytes, offset) << 8) | byteAt(bytes, offset + 1);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((byteAt(bytes, offset) << 24) |
      (byteAt(bytes, offset + 1) << 16) |
      (byteAt(bytes, offset + 2) << 8) |
      byteAt(bytes, offset + 3)) >>>
    0
  );
}

/** Four-character chunk id. */
function readChunkId(bytes: Uint8Array, offset: number): string {
  let text = '';
  for (let i = 0; i < 4; i += 1) text += String.fromCharCode(byteAt(bytes, offset + i));
  return text;
}

/**
 * ASCII text from a meta event.
 *
 * Byte-per-character, matching how `smf.ts` writes it. Meta events have no
 * encoding declaration, so anything cleverer would be guessing.
 */
function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let text = '';
  for (let i = 0; i < length; i += 1) text += String.fromCharCode(byteAt(bytes, offset + i));
  return text;
}

export interface VariableLengthResult {
  readonly value: number;
  /** Offset just past the quantity, or `null` if it ran off the end. */
  readonly next: number | null;
}

/**
 * Decodes a MIDI variable-length quantity.
 *
 * Seven bits per byte, high bit set on all but the last. Capped at four bytes,
 * which is the spec's maximum: without the cap a corrupt run of 0xFF bytes would
 * spin through the whole buffer accumulating a meaningless number.
 */
export function decodeVariableLength(
  bytes: Uint8Array,
  offset: number,
  limit = bytes.length
): VariableLengthResult {
  let value = 0;
  let cursor = offset;

  for (let i = 0; i < 4; i += 1) {
    if (cursor >= limit) return { value, next: null };

    const byte = byteAt(bytes, cursor);
    cursor += 1;
    value = (value << 7) | (byte & 0x7f);

    if ((byte & 0x80) === 0) return { value, next: cursor };
  }

  // Five continuation bytes is not a long delta time, it is corruption.
  return { value, next: null };
}

/* -------------------------------------------------------------------------- */
/* Header                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Decodes the header's division field.
 *
 * A negative value (high bit set) means SMPTE frames rather than ticks per
 * quarter. Returns `null` for a zero metrical division, which would make every
 * tick infinitely long.
 */
export function decodeDivision(raw: number): SmfDivision | null {
  if ((raw & 0x8000) === 0) {
    const ticksPerQuarter = raw & 0x7fff;
    return ticksPerQuarter > 0 ? { kind: 'ticksPerQuarter', ticksPerQuarter } : null;
  }

  // Frames per second is stored as a negative signed byte: -24, -25, -29, -30.
  const framesPerSecond = 256 - ((raw >> 8) & 0xff);
  const ticksPerFrame = raw & 0xff;
  if (framesPerSecond <= 0 || ticksPerFrame <= 0) return null;

  return {
    kind: 'smpte',
    framesPerSecond,
    ticksPerFrame,
    ticksPerSecond: framesPerSecond * ticksPerFrame,
  };
}

/* -------------------------------------------------------------------------- */
/* Track parsing                                                              */
/* -------------------------------------------------------------------------- */

/** Data bytes carried by a channel-voice status, excluding the status itself. */
function dataByteCount(status: number): number {
  const high = status & 0xf0;
  return high === 0xc0 || high === 0xd0 ? 1 : 2;
}

/**
 * Parses one track chunk into raw events.
 *
 * Running status is honoured: a data byte arriving with no status byte reuses
 * the previous channel status. The writer never emits it, but it is the single
 * most common thing a DAW does when it re-saves a file, so a reader that
 * ignored it would read a DAW-edited archive as garbage.
 */
function parseTrack(bytes: Uint8Array, start: number, end: number, track: number): TrackParse {
  const raw: RawEvent[] = [];
  const tempos: TempoChange[] = [];
  const warnings: string[] = [];

  let trackName: string | null = null;
  let description: string | null = null;
  let endOfTrackSeen = false;

  let cursor = start;
  let tick = 0;
  let runningStatus: number | null = null;
  let sequence = 0;

  while (cursor < end) {
    const delta = decodeVariableLength(bytes, cursor, end);
    if (delta.next === null) {
      warnings.push(`Track ${track + 1} ends inside a delta time; the rest was skipped.`);
      break;
    }
    cursor = delta.next;
    tick += delta.value;

    if (cursor >= end) {
      warnings.push(`Track ${track + 1} ends after a delta time with no event.`);
      break;
    }

    const first = byteAt(bytes, cursor);

    /* ---------------------------------------------------------------- */
    /* Meta events                                                       */
    /* ---------------------------------------------------------------- */
    if (first === 0xff) {
      // A meta or system message cancels running status.
      runningStatus = null;
      cursor += 1;

      if (cursor >= end) {
        warnings.push(`Track ${track + 1} ends inside a meta event.`);
        break;
      }

      const type = byteAt(bytes, cursor);
      cursor += 1;

      const length = decodeVariableLength(bytes, cursor, end);
      if (length.next === null) {
        warnings.push(`Track ${track + 1} ends inside a meta event length.`);
        break;
      }
      cursor = length.next;

      const dataStart = cursor;
      const available = Math.min(length.value, end - dataStart);
      if (available < length.value) {
        warnings.push(`Track ${track + 1} declares a meta event longer than the file.`);
      }

      if (type === META.endOfTrack) {
        endOfTrackSeen = true;
        break;
      }

      if (type === META.setTempo && available >= 3) {
        const microsecondsPerQuarter =
          (byteAt(bytes, dataStart) << 16) |
          (byteAt(bytes, dataStart + 1) << 8) |
          byteAt(bytes, dataStart + 2);

        if (microsecondsPerQuarter > 0) {
          tempos.push({
            tick,
            microsecondsPerQuarter,
            bpm: 60_000_000 / microsecondsPerQuarter,
          });
        } else {
          warnings.push('A tempo event declares zero microseconds per quarter; it was ignored.');
        }
      } else if (type === META.trackName && trackName === null && available > 0) {
        trackName = readAscii(bytes, dataStart, available);
      } else if (type === META.text && description === null && available > 0) {
        description = readAscii(bytes, dataStart, available);
      }

      // Unknown meta events are skipped by their declared length, which is
      // exactly why that length exists.
      cursor = dataStart + available;
      continue;
    }

    /* ---------------------------------------------------------------- */
    /* SysEx and escaped messages                                        */
    /* ---------------------------------------------------------------- */
    if (first === 0xf0 || first === 0xf7) {
      runningStatus = null;
      cursor += 1;

      const length = decodeVariableLength(bytes, cursor, end);
      if (length.next === null) {
        warnings.push(`Track ${track + 1} ends inside a SysEx length.`);
        break;
      }
      cursor = Math.min(end, length.next + length.value);
      continue;
    }

    /* ---------------------------------------------------------------- */
    /* Channel voice messages                                            */
    /* ---------------------------------------------------------------- */
    let status: number;

    if ((first & 0x80) !== 0) {
      // Other system messages (0xF1–0xFE) carry no length and cannot be
      // resynchronised from inside a file, so the track stops here rather than
      // reading arbitrary bytes as notes.
      if ((first & 0xf0) === 0xf0) {
        warnings.push(
          `Track ${track + 1} contains a system message (0x${first.toString(16)}) that cannot appear in a file; the rest was skipped.`
        );
        break;
      }
      status = first;
      runningStatus = first;
      cursor += 1;
    } else if (runningStatus !== null) {
      // Running status: the data byte belongs to the previous status.
      status = runningStatus;
    } else {
      warnings.push(
        `Track ${track + 1} starts with a data byte and no status byte; the rest was skipped.`
      );
      break;
    }

    const needed = dataByteCount(status);
    if (cursor + needed > end) {
      warnings.push(`Track ${track + 1} ends inside a channel message.`);
      break;
    }

    const message: number[] = [status];
    for (let i = 0; i < needed; i += 1) message.push(byteAt(bytes, cursor + i));
    cursor += needed;

    raw.push({ tick, bytes: message, track, sequence });
    sequence += 1;
  }

  if (!endOfTrackSeen) {
    warnings.push(`Track ${track + 1} has no end-of-track marker.`);
  }

  return { raw, tempos, trackName, description, endOfTrackSeen, warnings };
}

/* -------------------------------------------------------------------------- */
/* Tick to millisecond conversion                                             */
/* -------------------------------------------------------------------------- */

interface TempoSegment {
  readonly startTick: number;
  readonly startMs: number;
  readonly msPerTick: number;
}

/**
 * Builds a tick→millisecond converter from the tempo map.
 *
 * A tempo change part-way through a file scales everything after it, so the
 * conversion is piecewise: each segment records the millisecond position of its
 * own start rather than recomputing from tick zero. Accumulating from the
 * segment start also keeps the last note of a long file as accurate as the
 * first.
 */
export function makeTickToMs(
  division: SmfDivision,
  tempoChanges: readonly TempoChange[]
): (tick: number) => number {
  if (division.kind === 'smpte') {
    // SMPTE timing is absolute: tempo events do not affect it.
    const msPerTick = 1000 / division.ticksPerSecond;
    return (tick) => tick * msPerTick;
  }

  const ticksPerQuarter = division.ticksPerQuarter;
  const msPerTickFor = (microsecondsPerQuarter: number): number =>
    microsecondsPerQuarter / 1000 / ticksPerQuarter;

  const sorted = [...tempoChanges].sort((a, b) => a.tick - b.tick);
  const segments: TempoSegment[] = [
    { startTick: 0, startMs: 0, msPerTick: msPerTickFor(DEFAULT_MICROSECONDS_PER_QUARTER) },
  ];

  let currentMsPerTick = segments[0]?.msPerTick ?? 0;
  let lastTick = 0;
  let lastMs = 0;

  for (const tempo of sorted) {
    const msPerTick = msPerTickFor(tempo.microsecondsPerQuarter);

    if (tempo.tick <= 0) {
      // A tempo at tick zero replaces the assumed default rather than adding a
      // zero-length segment.
      currentMsPerTick = msPerTick;
      segments[0] = { startTick: 0, startMs: 0, msPerTick };
      continue;
    }

    lastMs += (tempo.tick - lastTick) * currentMsPerTick;
    lastTick = tempo.tick;
    currentMsPerTick = msPerTick;
    segments.push({ startTick: lastTick, startMs: lastMs, msPerTick });
  }

  return (tick) => {
    // Walking backwards finds the segment in one step for the common
    // single-tempo case and stays cheap for the handful a real file carries.
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const segment = segments[i];
      if (segment === undefined) continue;
      if (tick >= segment.startTick) {
        return segment.startMs + (tick - segment.startTick) * segment.msPerTick;
      }
    }
    return 0;
  };
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Reads a Standard MIDI File into the app's normalised event stream.
 *
 * Returns `null` only when the bytes are not a MIDI file — no `MThd` chunk, or a
 * division the format cannot express. Everything else, including a file that
 * stops half-way through a note, comes back as a usable result with warnings
 * attached, because a partial ghost is better than no ghost and an exception on
 * the drill screen is worse than both.
 */
export function readSmf(bytes: Uint8Array): SmfFile | null {
  // 14 bytes is the smallest possible header chunk.
  if (bytes.length < 14) return null;
  if (readChunkId(bytes, 0) !== 'MThd') return null;

  const headerLength = readUint32(bytes, 4);
  if (headerLength < 6) return null;

  const format = readUint16(bytes, 8);
  const declaredTrackCount = readUint16(bytes, 10);
  const division = decodeDivision(readUint16(bytes, 12));
  if (division === null) return null;

  const warnings: string[] = [];
  if (format > 2) {
    warnings.push(`Unknown MIDI file format ${format}; its tracks were read anyway.`);
  }

  const raw: RawEvent[] = [];
  const tempoChanges: TempoChange[] = [];
  let trackName: string | null = null;
  let description: string | null = null;
  let parsedTrackCount = 0;

  // Chunks follow the header. The header's declared length is honoured rather
  // than assumed to be 6, so a header carrying extra fields still parses.
  let cursor = 8 + headerLength;

  while (cursor + 8 <= bytes.length) {
    const id = readChunkId(bytes, cursor);
    const declaredLength = readUint32(bytes, cursor + 4);
    const dataStart = cursor + 8;
    const available = Math.min(declaredLength, bytes.length - dataStart);

    if (available < declaredLength) {
      warnings.push(
        `Chunk "${id}" declares ${declaredLength} bytes but only ${available} are present; it was read as far as it goes.`
      );
    }

    if (id === 'MTrk') {
      const parsed = parseTrack(bytes, dataStart, dataStart + available, parsedTrackCount);
      parsedTrackCount += 1;

      raw.push(...parsed.raw);
      tempoChanges.push(...parsed.tempos);
      warnings.push(...parsed.warnings);
      trackName ??= parsed.trackName;
      description ??= parsed.description;
    } else {
      // The spec requires readers to skip chunks they do not recognise.
      warnings.push(`Ignored an unknown "${id}" chunk.`);
    }

    const next = dataStart + available;
    // Guard against a zero-length loop on a malformed chunk table.
    if (next <= cursor) break;
    cursor = next;
  }

  if (parsedTrackCount === 0) {
    warnings.push('This file contains no track data.');
  } else if (parsedTrackCount !== declaredTrackCount) {
    warnings.push(
      `The header declares ${declaredTrackCount} track(s) but ${parsedTrackCount} were found.`
    );
  }

  const tickToMs = makeTickToMs(division, tempoChanges);

  // Sorting by tick first, then by track and position, keeps a merged format-1
  // file deterministic and preserves the writer's note-off-before-note-on
  // ordering at equal ticks.
  raw.sort((a, b) =>
    a.tick !== b.tick
      ? a.tick - b.tick
      : a.track !== b.track
        ? a.track - b.track
        : a.sequence - b.sequence
  );

  const events: MidiEvent[] = [];
  for (const item of raw) {
    const event = parseMidiMessage(item.bytes, tickToMs(item.tick));
    // `null` covers aftertouch, pitch bend and every CC but sustain: messages
    // the game does not model. Dropping them here keeps the ghost stream
    // identical in shape to a live one.
    if (event !== null) events.push(event);
  }

  const sortedTempos = [...tempoChanges].sort((a, b) => a.tick - b.tick);
  const initialTempo = sortedTempos.find((t) => t.tick <= 0) ?? sortedTempos[0];

  return {
    format,
    declaredTrackCount,
    parsedTrackCount,
    division,
    tempoChanges: sortedTempos,
    initialBpm: initialTempo?.bpm ?? 60_000_000 / DEFAULT_MICROSECONDS_PER_QUARTER,
    trackName,
    description,
    events,
    durationMs: events.reduce((max, e) => Math.max(max, e.time), 0),
    warnings,
  };
}

/**
 * Convenience wrapper for callers that only want the notes.
 *
 * Returns an empty list rather than `null` for an unreadable file, so a UI that
 * simply has nothing to show does not need a branch.
 */
export function readSmfEvents(bytes: Uint8Array): readonly MidiEvent[] {
  return readSmf(bytes)?.events ?? [];
}
