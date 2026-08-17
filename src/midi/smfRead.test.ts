/**
 * SMF reader tests.
 *
 * The strongest available check is a **round trip against `writeSmf`**: events
 * in, bytes out, events back. The writer was validated against an independently
 * written from-spec decoder, so it is a trustworthy fixture, and a round trip
 * exercises the header, the tick grid, variable-length delta times, the tempo
 * meta event and every message type in one assertion.
 *
 * Round-trip equality is *within a tick*, not exact. The writer quantises
 * milliseconds onto a 480-ticks-per-quarter grid, so a time that does not land
 * on a tick boundary comes back rounded. That is a property of the archive
 * format, not a reader bug, and pretending otherwise would mean writing a test
 * that only passes for tick-aligned inputs.
 *
 * After the round trip come the cases the writer can never produce and a DAW
 * can: running status, format 1, tempo changes mid-file, unknown chunks, and
 * every flavour of truncation.
 */

import { describe, expect, it } from 'vitest';
import { noteOff, noteOn, sustain, type MidiEvent } from '../core/scoring/events';
import { TICKS_PER_QUARTER, encodeVariableLength, writeSmf } from './smf';
import {
  DEFAULT_MICROSECONDS_PER_QUARTER,
  decodeDivision,
  decodeVariableLength,
  makeTickToMs,
  readSmf,
  readSmfEvents,
} from './smfRead';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Milliseconds one tick represents, i.e. the quantisation error budget. */
function msPerTick(bpm: number, ticksPerQuarter = TICKS_PER_QUARTER): number {
  return 60_000 / bpm / ticksPerQuarter;
}

/** A time that lands exactly on a tick boundary, so a round trip is exact. */
function tickAligned(ticks: number, bpm: number): number {
  return ticks * msPerTick(bpm);
}

function bytesOf(...parts: (number | number[])[]): number[] {
  return parts.flat();
}

function uint32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function uint16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

/** One byte per UTF-16 code unit, matching how `smf.ts` writes chunk ids. */
function ascii(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) bytes.push(text.charCodeAt(i));
  return bytes;
}

/** Builds a header chunk by hand, so malformed variants can be constructed. */
function header(options: {
  format?: number;
  tracks?: number;
  division?: number;
  length?: number;
}): number[] {
  return bytesOf(
    ascii('MThd'),
    uint32(options.length ?? 6),
    uint16(options.format ?? 0),
    uint16(options.tracks ?? 1),
    uint16(options.division ?? TICKS_PER_QUARTER)
  );
}

/** Wraps raw track data in an MTrk chunk with a correct length. */
function track(data: number[]): number[] {
  return bytesOf(ascii('MTrk'), uint32(data.length), data);
}

const END_OF_TRACK = [0x00, 0xff, 0x2f, 0x00];

function tempoEvent(microsecondsPerQuarter: number, delta = 0): number[] {
  return bytesOf(
    encodeVariableLength(delta),
    [0xff, 0x51, 0x03],
    [
      (microsecondsPerQuarter >> 16) & 0xff,
      (microsecondsPerQuarter >> 8) & 0xff,
      microsecondsPerQuarter & 0xff,
    ]
  );
}

function file(headerBytes: number[], ...trackChunks: number[][]): Uint8Array {
  return new Uint8Array(bytesOf(headerBytes, ...trackChunks));
}

/** Compares event streams allowing for the writer's tick quantisation. */
function expectEventsMatch(
  actual: readonly MidiEvent[],
  expected: readonly MidiEvent[],
  toleranceMs: number
): void {
  expect(actual).toHaveLength(expected.length);

  for (const [index, want] of expected.entries()) {
    const got = actual[index];
    expect(got, `event ${index}`).toBeDefined();
    if (got === undefined) continue;

    expect(got.kind, `event ${index} kind`).toBe(want.kind);
    expect(got.time, `event ${index} time`).toBeCloseTo(want.time, -Math.log10(toleranceMs));

    if (want.kind === 'noteOn' && got.kind === 'noteOn') {
      expect(got.note).toBe(want.note);
      expect(got.velocity).toBe(want.velocity);
    } else if (want.kind === 'noteOff' && got.kind === 'noteOff') {
      expect(got.note).toBe(want.note);
    } else if (want.kind === 'sustain' && got.kind === 'sustain') {
      expect(got.down).toBe(want.down);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* decodeVariableLength                                                       */
/* -------------------------------------------------------------------------- */

describe('decodeVariableLength', () => {
  it('decodes single-byte quantities', () => {
    expect(decodeVariableLength(new Uint8Array([0x00]), 0)).toEqual({ value: 0, next: 1 });
    expect(decodeVariableLength(new Uint8Array([0x40]), 0)).toEqual({ value: 64, next: 1 });
    expect(decodeVariableLength(new Uint8Array([0x7f]), 0)).toEqual({ value: 127, next: 1 });
  });

  it('decodes the specification\'s canonical multi-byte examples', () => {
    expect(decodeVariableLength(new Uint8Array([0x81, 0x00]), 0).value).toBe(128);
    expect(decodeVariableLength(new Uint8Array([0xc0, 0x00]), 0).value).toBe(8192);
    expect(decodeVariableLength(new Uint8Array([0xff, 0x7f]), 0).value).toBe(16383);
    expect(decodeVariableLength(new Uint8Array([0xc0, 0x80, 0x00]), 0).value).toBe(1048576);
  });

  it('is the exact inverse of the writer\'s encoder', () => {
    for (const value of [0, 1, 127, 128, 255, 8192, 16383, 16384, 1048576, 0x0fffffff]) {
      const encoded = new Uint8Array(encodeVariableLength(value));
      expect(decodeVariableLength(encoded, 0)).toEqual({ value, next: encoded.length });
    }
  });

  it('reports running off the end rather than reading past it', () => {
    // A delta time truncated by a torn write must not read adjacent memory.
    expect(decodeVariableLength(new Uint8Array([0x81]), 0).next).toBeNull();
    expect(decodeVariableLength(new Uint8Array([]), 0).next).toBeNull();
  });

  it('respects an explicit limit, so a track cannot read into the next chunk', () => {
    const bytes = new Uint8Array([0x81, 0x00, 0x99]);
    expect(decodeVariableLength(bytes, 0, 1).next).toBeNull();
  });

  it('refuses more than four continuation bytes', () => {
    // Otherwise a corrupt run of 0xFF spins through the whole buffer.
    const bytes = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0x00]);
    expect(decodeVariableLength(bytes, 0).next).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* decodeDivision                                                             */
/* -------------------------------------------------------------------------- */

describe('decodeDivision', () => {
  it('decodes metrical timing', () => {
    expect(decodeDivision(480)).toEqual({ kind: 'ticksPerQuarter', ticksPerQuarter: 480 });
    expect(decodeDivision(96)).toEqual({ kind: 'ticksPerQuarter', ticksPerQuarter: 96 });
  });

  it('rejects a zero metrical division', () => {
    // Every tick would be infinitely long.
    expect(decodeDivision(0)).toBeNull();
  });

  it('decodes SMPTE timing', () => {
    // -25 frames per second, 40 ticks per frame = 1000 ticks per second.
    const division = decodeDivision(0xe728);
    expect(division).toEqual({
      kind: 'smpte',
      framesPerSecond: 25,
      ticksPerFrame: 40,
      ticksPerSecond: 1000,
    });
  });

  it('rejects SMPTE timing with zero ticks per frame', () => {
    expect(decodeDivision(0xe700)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Round trip — the core guarantee                                            */
/* -------------------------------------------------------------------------- */

describe('round trip against writeSmf', () => {
  it('recovers a scale run exactly when the notes are tick-aligned', () => {
    const bpm = 120;
    const step = tickAligned(TICKS_PER_QUARTER, bpm); // one quarter note
    const events: MidiEvent[] = [];

    for (let i = 0; i < 8; i += 1) {
      events.push(noteOn(60 + i, i * step, 70 + i));
      events.push(noteOff(60 + i, i * step + step * 0.5));
    }

    const read = readSmf(writeSmf(events, { bpm }));
    expect(read).not.toBeNull();
    if (read === null) return;

    expectEventsMatch(read.events, events, 0.001);
  });

  it('recovers arbitrary millisecond timings to within one tick', () => {
    const bpm = 84;
    const tolerance = msPerTick(bpm);
    const events: MidiEvent[] = [
      noteOn(60, 0, 64),
      noteOff(60, 137),
      noteOn(62, 291, 91),
      noteOff(62, 402),
      noteOn(64, 733.4, 120),
      noteOff(64, 899.9),
    ];

    const read = readSmf(writeSmf(events, { bpm }));
    expect(read).not.toBeNull();
    if (read === null) return;

    expectEventsMatch(read.events, events, tolerance);
  });

  it('recovers the drill tempo from the tempo meta event', () => {
    for (const bpm of [60, 70, 80, 90, 100, 110, 120]) {
      const read = readSmf(writeSmf([noteOn(60, 0)], { bpm }));
      expect(read?.initialBpm).toBeCloseTo(bpm, 2);
    }
  });

  it('recovers sustain pedal events', () => {
    const bpm = 120;
    const events: MidiEvent[] = [
      sustain(true, 0),
      noteOn(60, 0, 80),
      noteOff(60, tickAligned(240, bpm)),
      sustain(false, tickAligned(480, bpm)),
    ];

    const read = readSmf(writeSmf(events, { bpm }));
    const pedal = read?.events.filter((e) => e.kind === 'sustain') ?? [];

    expect(pedal).toHaveLength(2);
    expect(pedal[0]).toMatchObject({ kind: 'sustain', down: true });
    expect(pedal[1]).toMatchObject({ kind: 'sustain', down: false });
  });

  it('recovers a chord as simultaneous note-ons', () => {
    const read = readSmf(writeSmf([noteOn(60, 0), noteOn(64, 0), noteOn(67, 0)], { bpm: 120 }));
    const ons = read?.events.filter((e) => e.kind === 'noteOn') ?? [];

    expect(ons).toHaveLength(3);
    expect(ons.every((e) => e.time === 0)).toBe(true);
    expect(ons.map((e) => e.note)).toEqual([60, 64, 67]);
  });

  it('preserves note-off-before-note-on ordering for a repeated pitch', () => {
    // The writer orders them so a repeated pitch reads as two notes; the reader
    // must not re-sort them back into an overlap.
    const bpm = 120;
    const at = tickAligned(480, bpm);
    const read = readSmf(writeSmf([noteOn(60, 0), noteOff(60, at), noteOn(60, at)], { bpm }));

    const kinds = read?.events.map((e) => e.kind) ?? [];
    expect(kinds).toEqual(['noteOn', 'noteOff', 'noteOn']);
  });

  it('preserves velocity exactly, since evenness is measured from it', () => {
    const events: MidiEvent[] = [1, 40, 64, 100, 127].map((v, i) =>
      noteOn(60 + i, tickAligned(i * 240, 120), v)
    );

    const read = readSmf(writeSmf(events, { bpm: 120 }));
    const velocities = read?.events.filter((e) => e.kind === 'noteOn').map((e) => e.velocity) ?? [];

    expect(velocities).toEqual([1, 40, 64, 100, 127]);
  });

  it('reads a zero-velocity note-on back as a note-off', () => {
    // MIDI semantics, and the same rule parse.ts applies to live input. A reader
    // that returned a silent note-on would leave every such note stuck down.
    const read = readSmf(writeSmf([{ kind: 'noteOn', note: 60, velocity: 0, time: 0 }], { bpm: 120 }));
    expect(read?.events).toEqual([{ kind: 'noteOff', note: 60, time: 0 }]);
  });

  it('recovers the track name and description meta events', () => {
    const read = readSmf(
      writeSmf([noteOn(60, 0)], {
        bpm: 90,
        trackName: 'C major',
        description: 'Szopenator scaleRunner — 90 bpm — grade A — 93.4',
      })
    );

    expect(read?.trackName).toBe('C major');
    expect(read?.description).toContain('grade A');
  });

  it('reports the file as format 0 with one track', () => {
    const read = readSmf(writeSmf([noteOn(60, 0)], { bpm: 120 }));
    expect(read?.format).toBe(0);
    expect(read?.declaredTrackCount).toBe(1);
    expect(read?.parsedTrackCount).toBe(1);
  });

  it('warns about nothing for a file the writer produced', () => {
    // The archive's own files must read cleanly, or the warning list is noise.
    const read = readSmf(
      writeSmf([noteOn(60, 0), noteOff(60, 250), sustain(true, 300)], {
        bpm: 100,
        trackName: 'G major',
        description: 'grade S',
      })
    );
    expect(read?.warnings).toEqual([]);
  });

  it('recovers a long run whose delta times need several bytes', () => {
    // Five minutes at 60 bpm is far past the single-byte delta range.
    const events: MidiEvent[] = [noteOn(60, 0), noteOn(62, 300_000)];
    const read = readSmf(writeSmf(events, { bpm: 60 }));

    expectEventsMatch(read?.events ?? [], events, msPerTick(60));
  });

  it('reports the duration of the last event', () => {
    const bpm = 120;
    const end = tickAligned(1920, bpm);
    const read = readSmf(writeSmf([noteOn(60, 0), noteOff(60, end)], { bpm }));
    expect(read?.durationMs).toBeCloseTo(end, 6);
  });

  it('round-trips an empty attempt as an empty event list', () => {
    const read = readSmf(writeSmf([], { bpm: 120 }));
    expect(read).not.toBeNull();
    expect(read?.events).toEqual([]);
    expect(read?.durationMs).toBe(0);
    expect(read?.warnings).toEqual([]);
  });

  it('survives a thousand-event attempt without drift', () => {
    const bpm = 120;
    const step = tickAligned(120, bpm); // sixteenth notes
    const events: MidiEvent[] = [];
    for (let i = 0; i < 1000; i += 1) events.push(noteOn(48 + (i % 40), i * step, 80));

    const read = readSmf(writeSmf(events, { bpm }));
    expect(read?.events).toHaveLength(1000);
    // The last event must be as accurate as the first: onsets are computed from
    // a tick total, not accumulated.
    expect(read?.events.at(-1)?.time).toBeCloseTo(999 * step, 6);
  });
});

/* -------------------------------------------------------------------------- */
/* Running status                                                             */
/* -------------------------------------------------------------------------- */

describe('running status', () => {
  it('reuses the previous status byte for a bare data pair', () => {
    // The writer never emits running status, but a file re-saved by a DAW will.
    const data = bytesOf(
      tempoEvent(DEFAULT_MICROSECONDS_PER_QUARTER),
      [0x00, 0x90, 60, 100], // note on, explicit status
      [0x60, 64, 100], // note on, running status
      [0x60, 67, 100], // note on, running status
      END_OF_TRACK
    );

    const read = readSmf(file(header({}), track(data)));
    const ons = read?.events.filter((e) => e.kind === 'noteOn') ?? [];

    expect(ons).toHaveLength(3);
    expect(ons.map((e) => e.note)).toEqual([60, 64, 67]);
    expect(read?.warnings).toEqual([]);
  });

  it('accumulates delta times correctly across running-status events', () => {
    const data = bytesOf(
      tempoEvent(500_000), // 120 bpm: one tick = 500/480 ms
      [0x00, 0x90, 60, 100],
      [encodeVariableLength(480), 62, 100].flat(),
      [encodeVariableLength(480), 64, 100].flat(),
      END_OF_TRACK
    );

    const times = readSmfEvents(file(header({}), track(data))).map((e) => e.time);
    expect(times[0]).toBeCloseTo(0, 6);
    expect(times[1]).toBeCloseTo(500, 6);
    expect(times[2]).toBeCloseTo(1000, 6);
  });

  it('honours running status for a zero-velocity release', () => {
    const data = bytesOf(
      [0x00, 0x90, 60, 100],
      [0x60, 60, 0], // running status, velocity 0 = release
      END_OF_TRACK
    );

    const events = readSmfEvents(file(header({}), track(data)));
    expect(events.map((e) => e.kind)).toEqual(['noteOn', 'noteOff']);
  });

  it('uses one data byte for running-status program change and aftertouch', () => {
    // These carry a single data byte; assuming two would desynchronise the
    // whole rest of the track.
    const data = bytesOf(
      [0x00, 0xc0, 5], // program change
      [0x00, 6], // running status program change
      [0x00, 0x90, 60, 100], // the note that must still be found
      END_OF_TRACK
    );

    const events = readSmfEvents(file(header({}), track(data)));
    expect(events).toEqual([{ kind: 'noteOn', note: 60, velocity: 100, time: 0 }]);
  });

  it('clears running status after a meta event', () => {
    // A meta event cancels running status, so a following bare data byte is
    // corruption rather than a note.
    const data = bytesOf(
      [0x00, 0x90, 60, 100],
      [0x00, 0xff, 0x01, 0x03],
      ascii('abc'),
      [0x00, 62, 100], // no status byte: unresolvable
      END_OF_TRACK
    );

    const read = readSmf(file(header({}), track(data)));
    expect(read?.events).toHaveLength(1);
    expect(read?.warnings.some((w) => w.includes('data byte and no status byte'))).toBe(true);
  });

  it('reports a track that opens with a bare data byte instead of guessing', () => {
    const data = bytesOf([0x00, 60, 100], END_OF_TRACK);
    const read = readSmf(file(header({}), track(data)));

    expect(read?.events).toEqual([]);
    expect(read?.warnings.some((w) => w.includes('no status byte'))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Tempo handling                                                             */
/* -------------------------------------------------------------------------- */

describe('tempo', () => {
  it('assumes 120 bpm when the file declares no tempo', () => {
    // The specification's default. Guessing anything else would misplace every
    // note of a tempo-less file.
    const data = bytesOf([0x00, 0x90, 60, 100], [encodeVariableLength(480), 0x80, 60, 64].flat(), END_OF_TRACK);
    const read = readSmf(file(header({}), track(data)));

    expect(read?.initialBpm).toBeCloseTo(120, 6);
    expect(read?.events[1]?.time).toBeCloseTo(500, 6);
  });

  it('applies a tempo change part-way through the file', () => {
    // 120 bpm for one quarter, then 60 bpm: the second quarter takes twice as
    // long. Applying the new tempo from tick zero would misplace the first note.
    const data = bytesOf(
      tempoEvent(500_000), // 120 bpm
      [0x00, 0x90, 60, 100], // tick 0
      tempoEvent(1_000_000, 480), // 60 bpm at tick 480
      [0x00, 0x90, 62, 100], // tick 480
      [encodeVariableLength(480), 64, 100].flat(), // tick 960
      END_OF_TRACK
    );

    const times = readSmfEvents(file(header({}), track(data))).map((e) => e.time);
    expect(times[0]).toBeCloseTo(0, 6);
    expect(times[1]).toBeCloseTo(500, 6); // one quarter at 120 bpm
    expect(times[2]).toBeCloseTo(1500, 6); // plus one quarter at 60 bpm
  });

  it('lists tempo changes in tick order', () => {
    const data = bytesOf(
      tempoEvent(500_000),
      tempoEvent(750_000, 960),
      [0x00, 0x90, 60, 100],
      END_OF_TRACK
    );

    const read = readSmf(file(header({}), track(data)));
    expect(read?.tempoChanges.map((t) => t.tick)).toEqual([0, 960]);
    expect(read?.tempoChanges[1]?.bpm).toBeCloseTo(80, 6);
  });

  it('ignores a tempo event declaring zero microseconds per quarter', () => {
    const data = bytesOf([0x00, 0xff, 0x51, 0x03, 0x00, 0x00, 0x00], [0x00, 0x90, 60, 100], END_OF_TRACK);
    const read = readSmf(file(header({}), track(data)));

    expect(read?.initialBpm).toBeCloseTo(120, 6);
    expect(read?.warnings.some((w) => w.includes('zero microseconds'))).toBe(true);
  });

  it('ignores a truncated tempo event body', () => {
    const data = bytesOf([0x00, 0xff, 0x51, 0x03, 0x07], END_OF_TRACK);
    expect(() => readSmf(file(header({}), track(data)))).not.toThrow();
  });
});

describe('makeTickToMs', () => {
  const metrical = { kind: 'ticksPerQuarter', ticksPerQuarter: 480 } as const;

  it('defaults to 120 bpm with no tempo changes', () => {
    const convert = makeTickToMs(metrical, []);
    expect(convert(480)).toBeCloseTo(500, 6);
  });

  it('is linear within a single tempo', () => {
    const convert = makeTickToMs(metrical, [{ tick: 0, microsecondsPerQuarter: 1_000_000, bpm: 60 }]);
    expect(convert(0)).toBe(0);
    expect(convert(480)).toBeCloseTo(1000, 6);
    expect(convert(4800)).toBeCloseTo(10_000, 6);
  });

  it('is piecewise across tempo changes', () => {
    const convert = makeTickToMs(metrical, [
      { tick: 0, microsecondsPerQuarter: 500_000, bpm: 120 },
      { tick: 480, microsecondsPerQuarter: 250_000, bpm: 240 },
    ]);

    expect(convert(480)).toBeCloseTo(500, 6);
    expect(convert(960)).toBeCloseTo(750, 6);
  });

  it('treats a tempo change at a negative tick as the initial tempo', () => {
    const convert = makeTickToMs(metrical, [
      { tick: -10, microsecondsPerQuarter: 1_000_000, bpm: 60 },
    ]);
    expect(convert(480)).toBeCloseTo(1000, 6);
  });

  it('ignores tempo events for SMPTE timing, which is absolute', () => {
    const convert = makeTickToMs(
      { kind: 'smpte', framesPerSecond: 25, ticksPerFrame: 40, ticksPerSecond: 1000 },
      [{ tick: 0, microsecondsPerQuarter: 250_000, bpm: 240 }]
    );
    expect(convert(1000)).toBeCloseTo(1000, 6);
  });

  it('never returns a negative time for a negative tick', () => {
    const convert = makeTickToMs(metrical, []);
    expect(convert(-100)).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Format 1                                                                   */
/* -------------------------------------------------------------------------- */

describe('format 1', () => {
  it('merges parallel tracks onto one timeline', () => {
    // A DAW that re-saves the archive will usually write format 1 with the
    // tempo alone in track 1.
    const conductor = track(bytesOf(tempoEvent(500_000), END_OF_TRACK));
    const notes = track(
      bytesOf([0x00, 0x90, 60, 100], [encodeVariableLength(480), 0x90, 64, 100].flat(), END_OF_TRACK)
    );
    const bass = track(bytesOf([0x00, 0x90, 36, 90], END_OF_TRACK));

    const read = readSmf(file(header({ format: 1, tracks: 3 }), conductor, notes, bass));

    expect(read?.format).toBe(1);
    expect(read?.parsedTrackCount).toBe(3);
    expect(read?.events).toHaveLength(3);
    // Sorted by time, so the two tick-zero notes come before the later one.
    expect(read?.events.map((e) => e.time.toFixed(0))).toEqual(['0', '0', '500']);
    expect(read?.warnings).toEqual([]);
  });

  it('applies a conductor-track tempo to notes in another track', () => {
    const conductor = track(bytesOf(tempoEvent(1_000_000), END_OF_TRACK)); // 60 bpm
    const notes = track(bytesOf([encodeVariableLength(480), 0x90, 60, 100].flat(), END_OF_TRACK));

    const read = readSmf(file(header({ format: 1, tracks: 2 }), conductor, notes));
    expect(read?.events[0]?.time).toBeCloseTo(1000, 6);
  });

  it('keeps running status independent per track', () => {
    // Status carries over within a track only. Leaking it between tracks would
    // read one track's notes with another's channel.
    const first = track(bytesOf([0x00, 0x90, 60, 100], END_OF_TRACK));
    const second = track(bytesOf([0x00, 62, 100], END_OF_TRACK));

    const read = readSmf(file(header({ format: 1, tracks: 2 }), first, second));
    expect(read?.events).toHaveLength(1);
    expect(read?.warnings.some((w) => w.includes('Track 2'))).toBe(true);
  });

  it('reads format 2 tracks rather than refusing the file', () => {
    const read = readSmf(
      file(
        header({ format: 2, tracks: 1 }),
        track(bytesOf(tempoEvent(500_000), [0x00, 0x90, 60, 100], END_OF_TRACK))
      )
    );
    expect(read?.format).toBe(2);
    expect(read?.events).toHaveLength(1);
  });

  it('warns about an unknown format but still reads the tracks', () => {
    const read = readSmf(
      file(header({ format: 7, tracks: 1 }), track(bytesOf([0x00, 0x90, 60, 100], END_OF_TRACK)))
    );
    expect(read?.events).toHaveLength(1);
    expect(read?.warnings.some((w) => w.includes('Unknown MIDI file format'))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Malformed and adversarial input                                            */
/* -------------------------------------------------------------------------- */

describe('malformed input', () => {
  it('returns null for bytes that are not a MIDI file', () => {
    expect(readSmf(new Uint8Array([]))).toBeNull();
    expect(readSmf(new Uint8Array(14))).toBeNull();
    expect(readSmf(new Uint8Array([...ascii('RIFF'), ...uint32(6), 0, 0, 0, 1, 1, 0xe0]))).toBeNull();
  });

  it('returns null for a file shorter than a header', () => {
    expect(readSmf(new Uint8Array(ascii('MThd')))).toBeNull();
  });

  it('returns null for a header declaring fewer than six bytes', () => {
    const bytes = new Uint8Array(bytesOf(ascii('MThd'), uint32(2), uint16(0), uint16(1), uint16(480)));
    expect(readSmf(bytes)).toBeNull();
  });

  it('returns null for a division of zero', () => {
    expect(readSmf(file(header({ division: 0 }), track(END_OF_TRACK)))).toBeNull();
  });

  it('never throws on random bytes that begin with a valid header', () => {
    // Fuzz-ish: a torn write leaves plausible header bytes followed by anything.
    for (let seed = 0; seed < 200; seed += 1) {
      const noise: number[] = [];
      let state = seed * 2654435761;
      for (let i = 0; i < 64; i += 1) {
        state = (state * 1103515245 + 12345) >>> 0;
        noise.push((state >>> 16) & 0xff);
      }
      const bytes = new Uint8Array(bytesOf(header({}), ascii('MTrk'), uint32(noise.length), noise));
      expect(() => readSmf(bytes), `seed ${seed}`).not.toThrow();
    }
  });

  it('never throws on a truncation at every possible length', () => {
    // The most realistic corruption: the process died mid-write.
    const complete = writeSmf([noteOn(60, 0), noteOff(60, 250), noteOn(64, 500)], {
      bpm: 100,
      trackName: 'C major',
      description: 'grade B',
    });

    for (let length = 0; length <= complete.length; length += 1) {
      expect(() => readSmf(complete.slice(0, length)), `length ${length}`).not.toThrow();
    }
  });

  it('reads what it can from a track truncated mid-message', () => {
    const data = bytesOf(
      tempoEvent(500_000),
      [0x00, 0x90, 60, 100],
      [encodeVariableLength(480), 0x90, 64].flat() // one byte short
    );

    const read = readSmf(file(header({}), track(data)));
    expect(read?.events).toHaveLength(1);
    expect(read?.warnings.some((w) => w.includes('ends inside a channel message'))).toBe(true);
  });

  it('reads a track with no end-of-track marker and says so', () => {
    const data = bytesOf([0x00, 0x90, 60, 100]);
    const read = readSmf(file(header({}), track(data)));

    expect(read?.events).toHaveLength(1);
    expect(read?.warnings.some((w) => w.includes('no end-of-track'))).toBe(true);
  });

  it('stops at end-of-track and ignores trailing bytes inside the chunk', () => {
    // Anything after end-of-track is not part of the performance.
    const data = bytesOf([0x00, 0x90, 60, 100], END_OF_TRACK, [0x00, 0x90, 99, 100]);
    const read = readSmf(file(header({}), track(data)));

    expect(read?.events).toHaveLength(1);
    expect(read?.events[0]).toMatchObject({ note: 60 });
  });

  it('clamps a declared track length that overruns the buffer', () => {
    const data = bytesOf([0x00, 0x90, 60, 100], END_OF_TRACK);
    // Declare far more bytes than are present.
    const chunk = bytesOf(ascii('MTrk'), uint32(data.length + 5000), data);
    const read = readSmf(new Uint8Array(bytesOf(header({}), chunk)));

    expect(read?.events).toHaveLength(1);
    expect(read?.warnings.some((w) => w.includes('declares'))).toBe(true);
  });

  it('handles a declared track length shorter than its data', () => {
    // The length is authoritative: a reader that ignored it would read the next
    // chunk's header as MIDI data.
    const data = bytesOf([0x00, 0x90, 60, 100], [0x00, 0x90, 64, 100], END_OF_TRACK);
    const chunk = bytesOf(ascii('MTrk'), uint32(4), data);
    const read = readSmf(new Uint8Array(bytesOf(header({}), chunk)));

    expect(read?.events).toHaveLength(1);
  });

  it('handles an empty track chunk', () => {
    const read = readSmf(file(header({}), track([])));
    expect(read?.events).toEqual([]);
    expect(read?.warnings.some((w) => w.includes('no end-of-track'))).toBe(true);
  });

  it('handles a file with a header and no tracks at all', () => {
    const read = readSmf(new Uint8Array(header({ tracks: 0 })));
    expect(read?.events).toEqual([]);
    expect(read?.warnings.some((w) => w.includes('no track data'))).toBe(true);
  });

  it('notes a mismatch between declared and present track counts', () => {
    const read = readSmf(file(header({ tracks: 4 }), track(END_OF_TRACK)));
    expect(read?.warnings.some((w) => w.includes('declares 4 track'))).toBe(true);
  });

  it('skips unknown chunks between tracks', () => {
    // The specification requires readers to skip chunks they do not know.
    const junk = bytesOf(ascii('XFIR'), uint32(6), [1, 2, 3, 4, 5, 6]);
    const notes = track(bytesOf([0x00, 0x90, 60, 100], END_OF_TRACK));
    const read = readSmf(new Uint8Array(bytesOf(header({ tracks: 1 }), junk, notes)));

    expect(read?.events).toHaveLength(1);
    expect(read?.warnings.some((w) => w.includes('unknown "XFIR" chunk'))).toBe(true);
  });

  it('tolerates a header longer than six bytes', () => {
    // Extra header fields are legal; the declared length says where tracks begin.
    const longHeader = bytesOf(
      ascii('MThd'),
      uint32(8),
      uint16(0),
      uint16(1),
      uint16(TICKS_PER_QUARTER),
      uint16(0)
    );
    const read = readSmf(new Uint8Array(bytesOf(longHeader, track(bytesOf([0x00, 0x90, 60, 100], END_OF_TRACK)))));
    expect(read?.events).toHaveLength(1);
  });

  it('skips unknown meta events by their declared length', () => {
    const data = bytesOf(
      [0x00, 0xff, 0x7f, 0x04, 0xde, 0xad, 0xbe, 0xef], // sequencer-specific
      [0x00, 0xff, 0x20, 0x01, 0x00], // channel prefix
      [0x00, 0x90, 60, 100],
      END_OF_TRACK
    );

    const read = readSmf(file(header({}), track(data)));
    expect(read?.events).toEqual([{ kind: 'noteOn', note: 60, velocity: 100, time: 0 }]);
  });

  it('skips a meta event with a multi-byte length', () => {
    const text = ascii('x'.repeat(200));
    const data = bytesOf(
      [0x00, 0xff, 0x01],
      encodeVariableLength(text.length),
      text,
      [0x00, 0x90, 60, 100],
      END_OF_TRACK
    );

    const read = readSmf(file(header({}), track(data)));
    expect(read?.events).toHaveLength(1);
    expect(read?.description).toHaveLength(200);
  });

  it('skips SysEx blocks', () => {
    const data = bytesOf(
      [0x00, 0xf0, 0x05, 0x7e, 0x00, 0x06, 0x01, 0xf7],
      [0x00, 0x90, 60, 100],
      END_OF_TRACK
    );

    const read = readSmf(file(header({}), track(data)));
    expect(read?.events).toEqual([{ kind: 'noteOn', note: 60, velocity: 100, time: 0 }]);
  });

  it('drops messages the game does not model', () => {
    // Pitch bend, aftertouch and every CC except sustain are not part of the
    // scoring contract, so a ghost stream must not contain them.
    const data = bytesOf(
      [0x00, 0xe0, 0x00, 0x40], // pitch bend
      [0x00, 0xa0, 60, 90], // poly aftertouch
      [0x00, 0xb0, 7, 100], // CC7 volume
      [0x00, 0xb0, 64, 127], // CC64 sustain, which IS modelled
      [0x00, 0x90, 60, 100],
      END_OF_TRACK
    );

    const events = readSmfEvents(file(header({}), track(data)));
    expect(events.map((e) => e.kind)).toEqual(['sustain', 'noteOn']);
  });

  it('stops a track at a system message that cannot appear in a file', () => {
    const data = bytesOf([0x00, 0x90, 60, 100], [0x00, 0xf8], [0x00, 0x90, 64, 100], END_OF_TRACK);
    const read = readSmf(file(header({}), track(data)));

    expect(read?.events).toHaveLength(1);
    expect(read?.warnings.some((w) => w.includes('system message'))).toBe(true);
  });

  it('reads a file whose delta times are all zero', () => {
    const data = bytesOf(
      [0x00, 0x90, 60, 100],
      [0x00, 0x90, 62, 100],
      [0x00, 0x90, 64, 100],
      END_OF_TRACK
    );

    const events = readSmfEvents(file(header({}), track(data)));
    expect(events.every((e) => e.time === 0)).toBe(true);
    expect(events).toHaveLength(3);
  });

  it('reads SMPTE-timed files on a real millisecond timeline', () => {
    // 25 fps × 40 ticks = 1000 ticks per second, so 500 ticks is 500 ms.
    const data = bytesOf(
      [0x00, 0x90, 60, 100],
      [encodeVariableLength(500), 0x90, 64, 100].flat(),
      END_OF_TRACK
    );

    const events = readSmfEvents(file(header({ division: 0xe728 }), track(data)));
    expect(events[1]?.time).toBeCloseTo(500, 6);
  });
});

/* -------------------------------------------------------------------------- */
/* readSmfEvents                                                              */
/* -------------------------------------------------------------------------- */

describe('readSmfEvents', () => {
  it('returns an empty list for an unreadable file instead of null', () => {
    expect(readSmfEvents(new Uint8Array([1, 2, 3]))).toEqual([]);
  });

  it('returns events in non-decreasing time order', () => {
    const events = readSmfEvents(
      writeSmf([noteOn(64, 500), noteOn(60, 0), noteOff(60, 250)], { bpm: 120 })
    );
    for (let i = 1; i < events.length; i += 1) {
      expect(events[i]?.time ?? 0).toBeGreaterThanOrEqual(events[i - 1]?.time ?? 0);
    }
  });
});
