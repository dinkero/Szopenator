import { describe, expect, it } from 'vitest';
import {
  CC_SUSTAIN,
  describeMidiMessage,
  formatMidiBytes,
  parseChannelMessage,
  parseMidiMessage,
  SUSTAIN_THRESHOLD,
} from './parse';

describe('parseChannelMessage', () => {
  it('splits status, channel and data bytes', () => {
    const result = parseChannelMessage([0x91, 60, 100]);
    expect(result).toEqual({ status: 0x90, channel: 1, data1: 60, data2: 100 });
  });

  it('reads the channel from the low nibble', () => {
    expect(parseChannelMessage([0x9f, 60, 100])?.channel).toBe(15);
    expect(parseChannelMessage([0x90, 60, 100])?.channel).toBe(0);
  });

  it('rejects a data byte in the status position', () => {
    // No running-status reconstruction: USB-MIDI always sends a status byte.
    expect(parseChannelMessage([60, 100])).toBeNull();
  });

  it('rejects system messages', () => {
    expect(parseChannelMessage([0xf8])).toBeNull();
    expect(parseChannelMessage([0xfe])).toBeNull();
  });

  it('rejects an empty message', () => {
    expect(parseChannelMessage([])).toBeNull();
  });

  it('rejects a truncated two-data-byte message', () => {
    expect(parseChannelMessage([0x90, 60])).toBeNull();
  });

  it('accepts single-data-byte messages at length two', () => {
    expect(parseChannelMessage([0xc0, 5])).toEqual({
      status: 0xc0,
      channel: 0,
      data1: 5,
      data2: 0,
    });
    expect(parseChannelMessage([0xd0, 64])?.status).toBe(0xd0);
  });
});

describe('parseMidiMessage', () => {
  it('normalises note on', () => {
    expect(parseMidiMessage([0x90, 60, 100], 1234)).toEqual({
      kind: 'noteOn',
      note: 60,
      velocity: 100,
      time: 1234,
    });
  });

  it('normalises note off', () => {
    expect(parseMidiMessage([0x80, 60, 0], 500)).toEqual({
      kind: 'noteOff',
      note: 60,
      time: 500,
    });
  });

  it('treats note on with velocity 0 as note off', () => {
    // The spec case that keyboards actually use for key release. Getting this
    // wrong leaves every note stuck on.
    expect(parseMidiMessage([0x90, 64, 0], 42)).toEqual({
      kind: 'noteOff',
      note: 64,
      time: 42,
    });
  });

  it('keeps note off velocity out of the event', () => {
    // Release velocity is not modelled; it must not leak in as a note-on.
    const event = parseMidiMessage([0x80, 60, 64], 0);
    expect(event?.kind).toBe('noteOff');
  });

  it('merges channels rather than filtering them', () => {
    // A controller transmitting on channel 10 must not silently produce nothing.
    const event = parseMidiMessage([0x99, 60, 80], 0);
    expect(event).toEqual({ kind: 'noteOn', note: 60, velocity: 80, time: 0 });
  });

  it('reads sustain down at and above the threshold', () => {
    expect(parseMidiMessage([0xb0, CC_SUSTAIN, 127], 10)).toEqual({
      kind: 'sustain',
      down: true,
      time: 10,
    });
    expect(parseMidiMessage([0xb0, CC_SUSTAIN, SUSTAIN_THRESHOLD], 10)).toEqual({
      kind: 'sustain',
      down: true,
      time: 10,
    });
  });

  it('reads sustain up below the threshold', () => {
    expect(parseMidiMessage([0xb0, CC_SUSTAIN, SUSTAIN_THRESHOLD - 1], 10)).toEqual({
      kind: 'sustain',
      down: false,
      time: 10,
    });
    expect(parseMidiMessage([0xb0, CC_SUSTAIN, 0], 10)).toEqual({
      kind: 'sustain',
      down: false,
      time: 10,
    });
  });

  it('ignores controllers other than sustain', () => {
    expect(parseMidiMessage([0xb0, 1, 64], 0)).toBeNull();
    expect(parseMidiMessage([0xb0, 7, 100], 0)).toBeNull();
  });

  it('ignores messages the game does not model', () => {
    expect(parseMidiMessage([0xa0, 60, 64], 0)).toBeNull(); // poly aftertouch
    expect(parseMidiMessage([0xd0, 64], 0)).toBeNull(); // channel aftertouch
    expect(parseMidiMessage([0xe0, 0, 64], 0)).toBeNull(); // pitch bend
    expect(parseMidiMessage([0xc0, 5], 0)).toBeNull(); // program change
    expect(parseMidiMessage([0xf8], 0)).toBeNull(); // clock
  });

  it('passes the supplied timestamp through untouched', () => {
    // core/ owns no clock; whatever the caller measured is what lands.
    expect(parseMidiMessage([0x90, 60, 1], 987.654)?.time).toBe(987.654);
  });
});

describe('describeMidiMessage', () => {
  it('describes a note on with name, number and 1-based channel', () => {
    expect(describeMidiMessage([0x90, 60, 100])).toBe('Note On C4 (60) vel 100 ch 1');
  });

  it('shows a velocity-0 note on as a note off', () => {
    expect(describeMidiMessage([0x90, 60, 0])).toBe('Note Off C4 (60) (vel 0) ch 1');
  });

  it('labels sustain state', () => {
    expect(describeMidiMessage([0xb0, 64, 127])).toBe('Sustain 127 (down) ch 1');
    expect(describeMidiMessage([0xb0, 64, 0])).toBe('Sustain 0 (up) ch 1');
  });

  it('names other controllers by number', () => {
    expect(describeMidiMessage([0xb0, 7, 90])).toBe('CC7 90 ch 1');
  });

  it('uses sharp spelling by default and honours flats when asked', () => {
    expect(describeMidiMessage([0x90, 61, 100])).toContain('C#4');
    expect(describeMidiMessage([0x90, 61, 100], 'flat')).toContain('Db4');
  });

  it('never uses the Polish H for B natural', () => {
    // B natural is `B`. `H` would corrupt every chord symbol downstream.
    const description = describeMidiMessage([0x90, 71, 100]);
    expect(description).toContain('B4');
    expect(description).not.toContain('H');
  });

  it('labels system and malformed messages instead of throwing', () => {
    expect(describeMidiMessage([0xf8])).toBe('System 0xf8');
    expect(describeMidiMessage([60, 100])).toBe('Unhandled 3c 64');
  });

  it('reports the true channel for a high-channel message', () => {
    expect(describeMidiMessage([0x9f, 60, 100])).toContain('ch 16');
  });
});

describe('formatMidiBytes', () => {
  it('pads to two hex digits', () => {
    expect(formatMidiBytes([0x90, 0x3c, 0x05])).toBe('90 3c 05');
  });

  it('handles an empty array', () => {
    expect(formatMidiBytes([])).toBe('');
  });
});
