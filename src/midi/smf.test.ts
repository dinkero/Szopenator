import { describe, expect, it } from 'vitest';
import { noteOff, noteOn, sustain, type MidiEvent } from '../core/scoring/events';
import {
  TICKS_PER_QUARTER,
  closeDanglingNotes,
  encodeVariableLength,
  msToTicks,
  writeSmf,
} from './smf';

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.slice(offset, offset + length));
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) << 24) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)
  );
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

describe('encodeVariableLength', () => {
  it('encodes values that fit in seven bits as one byte', () => {
    expect(encodeVariableLength(0)).toEqual([0x00]);
    expect(encodeVariableLength(64)).toEqual([0x40]);
    expect(encodeVariableLength(127)).toEqual([0x7f]);
  });

  it('encodes multi-byte values with continuation bits', () => {
    // Canonical examples from the MIDI file specification.
    expect(encodeVariableLength(128)).toEqual([0x81, 0x00]);
    expect(encodeVariableLength(8192)).toEqual([0xc0, 0x00]);
    expect(encodeVariableLength(16383)).toEqual([0xff, 0x7f]);
    expect(encodeVariableLength(1048576)).toEqual([0xc0, 0x80, 0x00]);
  });

  it('sets the high bit on every byte except the last', () => {
    const bytes = encodeVariableLength(1048576);
    bytes.slice(0, -1).forEach((b) => {
      expect(b & 0x80).toBe(0x80);
    });
    expect((bytes.at(-1) ?? 0) & 0x80).toBe(0);
  });

  it('rejects negative and fractional values', () => {
    expect(() => encodeVariableLength(-1)).toThrow();
    expect(() => encodeVariableLength(1.5)).toThrow();
  });
});

describe('msToTicks', () => {
  it('maps a quarter note at 120 bpm to one quarter of ticks', () => {
    // At 120 bpm a quarter note is 500 ms.
    expect(msToTicks(500, 120)).toBe(TICKS_PER_QUARTER);
  });

  it('maps a bar at 60 bpm to four quarters of ticks', () => {
    expect(msToTicks(4000, 60)).toBe(4 * TICKS_PER_QUARTER);
  });

  it('scales with tempo', () => {
    // The same wall-clock duration is more musical time at a faster tempo.
    expect(msToTicks(1000, 60)).toBe(TICKS_PER_QUARTER);
    expect(msToTicks(1000, 120)).toBe(2 * TICKS_PER_QUARTER);
  });

  it('rounds to the nearest tick rather than truncating', () => {
    // Truncation would bias the whole performance behind the grid.
    const nearlyOneTick = (60_000 / 120 / TICKS_PER_QUARTER) * 0.6;
    expect(msToTicks(nearlyOneTick, 120)).toBe(1);
  });

  it('never returns a negative tick', () => {
    expect(msToTicks(-500, 120)).toBe(0);
  });
});

describe('writeSmf header', () => {
  const bytes = writeSmf([noteOn(60, 0)], { bpm: 120 });

  it('starts with a valid MThd chunk', () => {
    expect(ascii(bytes, 0, 4)).toBe('MThd');
    expect(readUint32(bytes, 4)).toBe(6);
  });

  it('declares format 0 with a single track', () => {
    // Format 0 is the most widely supported variant and the drill is one part.
    expect(readUint16(bytes, 8)).toBe(0);
    expect(readUint16(bytes, 10)).toBe(1);
  });

  it('declares the tick division', () => {
    expect(readUint16(bytes, 12)).toBe(TICKS_PER_QUARTER);
  });

  it('follows the header with an MTrk chunk whose length matches its data', () => {
    expect(ascii(bytes, 14, 4)).toBe('MTrk');
    const declared = readUint32(bytes, 18);
    expect(bytes.length - 22).toBe(declared);
  });

  it('ends with an end-of-track meta event', () => {
    // Some hosts reject a file without it.
    expect([...bytes.slice(-4)]).toEqual([0x00, 0xff, 0x2f, 0x00]);
  });

  it('rejects a non-positive tempo', () => {
    expect(() => writeSmf([], { bpm: 0 })).toThrow();
    expect(() => writeSmf([], { bpm: -120 })).toThrow();
  });
});

describe('writeSmf tempo', () => {
  it('writes a tempo meta event matching the drill bpm', () => {
    // Without this the file would import at the DAW default and every note
    // would sit off the grid, making the recording useless for review.
    const bytes = writeSmf([noteOn(60, 0)], { bpm: 80 });
    const index = [...bytes].findIndex(
      (b, i) => b === 0xff && bytes[i + 1] === 0x51 && bytes[i + 2] === 0x03
    );
    expect(index).toBeGreaterThan(-1);

    const microseconds =
      ((bytes[index + 3] ?? 0) << 16) | ((bytes[index + 4] ?? 0) << 8) | (bytes[index + 5] ?? 0);
    expect(microseconds).toBe(Math.round(60_000_000 / 80));
  });

  it('writes a 4/4 time signature', () => {
    const bytes = writeSmf([noteOn(60, 0)], { bpm: 120 });
    const index = [...bytes].findIndex(
      (b, i) => b === 0xff && bytes[i + 1] === 0x58 && bytes[i + 2] === 0x04
    );
    expect(index).toBeGreaterThan(-1);
    expect(bytes[index + 3]).toBe(4);
    expect(bytes[index + 4]).toBe(2); // 2^2 = quarter-note denominator
  });

  it('writes the track name when given', () => {
    const bytes = writeSmf([noteOn(60, 0)], { bpm: 120, trackName: 'C major' });
    expect(ascii(bytes, 0, bytes.length)).toContain('C major');
  });

  it('writes a description meta event when given', () => {
    const bytes = writeSmf([noteOn(60, 0)], { bpm: 120, description: 'grade S' });
    expect(ascii(bytes, 0, bytes.length)).toContain('grade S');
  });
});

describe('writeSmf events', () => {
  it('writes note on and note off with the right status bytes', () => {
    const bytes = writeSmf([noteOn(60, 0, 100), noteOff(60, 500)], { bpm: 120 });
    const flat = [...bytes];
    expect(flat).toContain(0x90);
    expect(flat).toContain(0x80);
  });

  it('preserves note number and velocity', () => {
    const bytes = writeSmf([noteOn(64, 0, 99)], { bpm: 120 });
    const index = [...bytes].indexOf(0x90);
    expect(bytes[index + 1]).toBe(64);
    expect(bytes[index + 2]).toBe(99);
  });

  it('writes sustain as CC64 with the pedal state', () => {
    const bytes = writeSmf([sustain(true, 0), sustain(false, 500)], { bpm: 120 });
    const down = [...bytes].findIndex(
      (b, i) => b === 0xb0 && bytes[i + 1] === 64 && bytes[i + 2] === 127
    );
    const up = [...bytes].findIndex(
      (b, i) => b === 0xb0 && bytes[i + 1] === 64 && bytes[i + 2] === 0
    );
    expect(down).toBeGreaterThan(-1);
    expect(up).toBeGreaterThan(-1);
  });

  it('sorts events onto the tick grid regardless of input order', () => {
    const inOrder = writeSmf([noteOn(60, 0), noteOn(62, 500)], { bpm: 120 });
    const shuffled = writeSmf([noteOn(62, 500), noteOn(60, 0)], { bpm: 120 });
    expect([...shuffled]).toEqual([...inOrder]);
  });

  it('orders a note off before a note on at the same tick', () => {
    // A repeated pitch must read as two notes, not one overlapping blur.
    const bytes = writeSmf([noteOn(60, 500), noteOff(60, 500)], { bpm: 120 });
    const offIndex = [...bytes].indexOf(0x80);
    const onIndexes = [...bytes].reduce<number[]>(
      (acc, b, i) => (b === 0x90 ? [...acc, i] : acc),
      []
    );
    const lastOn = onIndexes.at(-1) ?? -1;
    expect(offIndex).toBeLessThan(lastOn);
  });

  it('clamps out-of-range note numbers and velocities into 7-bit', () => {
    // Malformed input must not corrupt the byte stream and break the file.
    const bytes = writeSmf(
      [{ kind: 'noteOn', note: 200, velocity: 999, time: 0 }],
      { bpm: 120 }
    );
    const index = [...bytes].indexOf(0x90);
    expect(bytes[index + 1]).toBeLessThanOrEqual(127);
    expect(bytes[index + 2]).toBeLessThanOrEqual(127);
  });

  it('produces a valid file for an empty event list', () => {
    const bytes = writeSmf([], { bpm: 120 });
    expect(ascii(bytes, 0, 4)).toBe('MThd');
    expect(ascii(bytes, 14, 4)).toBe('MTrk');
    expect(readUint32(bytes, 18)).toBe(bytes.length - 22);
  });

  it('handles a long gap that needs a multi-byte delta time', () => {
    // Five minutes at 60 bpm is well past the single-byte delta range.
    const bytes = writeSmf([noteOn(60, 0), noteOn(62, 300_000)], { bpm: 60 });
    expect(readUint32(bytes, 18)).toBe(bytes.length - 22);
  });

  it('keeps chord notes on the same tick', () => {
    const bytes = writeSmf([noteOn(60, 0), noteOn(64, 0), noteOn(67, 0)], { bpm: 120 });
    // Three note-ons, and the two after the first carry a zero delta.
    const onCount = [...bytes].filter((b) => b === 0x90).length;
    expect(onCount).toBe(3);
  });
});

describe('closeDanglingNotes', () => {
  it('closes a note left held at the end of the attempt', () => {
    // Holding the last note of a scale is normal; an unterminated note renders
    // as zero-length or infinite in a DAW.
    const events: MidiEvent[] = [noteOn(60, 100)];
    const closed = closeDanglingNotes(events, 2000);

    expect(closed).toHaveLength(2);
    expect(closed[1]).toEqual({ kind: 'noteOff', note: 60, time: 2000 });
  });

  it('leaves a properly closed stream untouched', () => {
    const events: MidiEvent[] = [noteOn(60, 0), noteOff(60, 500)];
    expect(closeDanglingNotes(events, 2000)).toEqual(events);
  });

  it('closes several held notes in ascending pitch order', () => {
    const closed = closeDanglingNotes([noteOn(67, 0), noteOn(60, 0)], 1000);
    const offs = closed.filter((e) => e.kind === 'noteOff');
    expect(offs.map((e) => e.note)).toEqual([60, 67]);
  });

  it('never closes a note before it started', () => {
    // A caller passing a too-early end time must not invert the note.
    const closed = closeDanglingNotes([noteOn(60, 5000)], 1000);
    expect(closed[1]?.time).toBe(5000);
  });

  it('handles a re-struck note that is closed once', () => {
    const closed = closeDanglingNotes(
      [noteOn(60, 0), noteOff(60, 100), noteOn(60, 200)],
      1000
    );
    expect(closed.filter((e) => e.kind === 'noteOff')).toHaveLength(2);
  });

  it('returns an empty list unchanged', () => {
    expect(closeDanglingNotes([], 1000)).toEqual([]);
  });

  it('ignores sustain events when closing notes', () => {
    const closed = closeDanglingNotes([sustain(true, 0)], 1000);
    expect(closed).toHaveLength(1);
  });
});
