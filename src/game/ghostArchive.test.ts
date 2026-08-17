/**
 * Ghost archive loading.
 *
 * The bridge is stubbed rather than mocked at the module level, because the
 * behaviour under test is precisely "what happens when `window.szopenator` is
 * absent, throws, or returns nothing" — the situations a plain `vite` renderer
 * and a broken install actually produce.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteOff, noteOn, sustain } from '../core/scoring/events';
import { createProfile, withRecord, type Profile } from '../core/profile/profile';
import { writeSmf } from '../midi/smf';
import {
  describeGhostUnavailable,
  loadGhostFromFile,
  loadPersonalBestGhost,
  placeGhostOnTimeline,
  type GhostUnavailableReason,
} from './ghostArchive';
import { toGhostNotes } from '../core/ghost/ghost';

const NOW = '2026-01-15T10:00:00.000Z';
const CELL = 'scaleRunner:0:right';
const FILE = '2026-01-15T10-00-00-000Z-scaleRunner.mid';

/** A short, well-formed archived attempt. */
function sampleBytes(): Uint8Array {
  return writeSmf(
    [noteOn(60, 0, 80), noteOff(60, 400), noteOn(62, 500, 90), noteOff(62, 900), sustain(true, 0)],
    { bpm: 120, trackName: 'C major', description: 'grade A' }
  );
}

/** Installs a fake preload bridge exposing only what this module uses. */
function stubArchive(readRecording: (file: string) => Promise<Uint8Array | null>): void {
  vi.stubGlobal('window', {
    szopenator: {
      archive: {
        readRecording,
        listRecordings: () => Promise.resolve([]),
        saveRecording: () => Promise.reject(new Error('not used')),
      },
    },
  });
}

/** A renderer with no preload bridge at all: plain `vite`, or a test. */
function stubNoBridge(): void {
  vi.stubGlobal('window', {});
}

function profileWithBest(archivedFile: string | null): Profile {
  return withRecord(createProfile(NOW), {
    cellId: CELL,
    bpm: 120,
    composite: 94,
    grade: 'A',
    evenness: 88,
    accuracy: 100,
    maxCombo: 16,
    achievedAt: NOW,
    archivedFile,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadGhostFromFile', () => {
  it('reads an archived attempt into ghost notes', async () => {
    stubArchive(() => Promise.resolve(sampleBytes()));
    const result = await loadGhostFromFile(FILE);

    expect(result.reason).toBeNull();
    expect(result.file).toBe(FILE);
    expect(result.attempt?.notes.map((n) => n.note)).toEqual([60, 62]);
  });

  it('reports the tempo the archived file declares', async () => {
    // The archived tempo may differ from today's drill, and the UI has to be
    // able to say so rather than silently comparing different speeds.
    stubArchive(() => Promise.resolve(writeSmf([noteOn(60, 0), noteOff(60, 100)], { bpm: 80 })));
    const result = await loadGhostFromFile(FILE);

    expect(result.bpm).toBeCloseTo(80, 2);
  });

  it('preserves velocities, since the ghost is a record of touch', async () => {
    stubArchive(() =>
      Promise.resolve(writeSmf([noteOn(60, 0, 42), noteOff(60, 200)], { bpm: 120 }))
    );
    const result = await loadGhostFromFile(FILE);

    expect(result.attempt?.notes[0]?.velocity).toBe(42);
  });

  it('passes the reader\'s warnings through without failing', async () => {
    // A truncated file is a usable ghost with a caveat, not a dead end.
    const complete = sampleBytes();
    stubArchive(() => Promise.resolve(complete.slice(0, complete.length - 3)));
    const result = await loadGhostFromFile(FILE);

    expect(result.attempt).not.toBeNull();
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('reports a missing bridge rather than throwing', async () => {
    stubNoBridge();
    expect((await loadGhostFromFile(FILE)).reason).toBe('noBridge');
  });

  it('reports a file the archive no longer has', async () => {
    stubArchive(() => Promise.resolve(null));
    expect((await loadGhostFromFile(FILE)).reason).toBe('fileMissing');
  });

  it('treats a zero-length file as missing', async () => {
    stubArchive(() => Promise.resolve(new Uint8Array()));
    expect((await loadGhostFromFile(FILE)).reason).toBe('fileMissing');
  });

  it('reports bytes that are not a MIDI file', async () => {
    stubArchive(() => Promise.resolve(new Uint8Array([1, 2, 3, 4, 5])));
    expect((await loadGhostFromFile(FILE)).reason).toBe('unreadable');
  });

  it('reports a readable file that contains no notes', async () => {
    stubArchive(() => Promise.resolve(writeSmf([], { bpm: 120 })));
    const result = await loadGhostFromFile(FILE);

    expect(result.reason).toBe('empty');
    expect(result.attempt).toBeNull();
  });

  it('reports a bridge failure without propagating the exception', async () => {
    // A disk error must never take the drill screen down with it.
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubArchive(() => Promise.reject(new Error('EIO')));

    const result = await loadGhostFromFile(FILE);
    expect(result.reason).toBe('error');
    expect(result.attempt).toBeNull();
  });

  it('never rejects, whatever the bridge does', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const behaviour of [
      () => Promise.reject(new Error('boom')),
      () => Promise.resolve(null),
      () => Promise.resolve(new Uint8Array()),
      () => Promise.resolve(new Uint8Array([0xff, 0xff])),
    ]) {
      stubArchive(behaviour);
      await expect(loadGhostFromFile(FILE)).resolves.toBeDefined();
    }
  });
});

describe('loadPersonalBestGhost', () => {
  it('loads the ghost named on the record', async () => {
    const seen: string[] = [];
    stubArchive((file) => {
      seen.push(file);
      return Promise.resolve(sampleBytes());
    });

    const result = await loadPersonalBestGhost(profileWithBest(FILE), CELL);

    expect(seen).toEqual([FILE]);
    expect(result.attempt?.notes).toHaveLength(2);
  });

  it('reports no record for a cell never attempted', async () => {
    stubArchive(() => Promise.resolve(sampleBytes()));
    expect((await loadPersonalBestGhost(createProfile(NOW), CELL)).reason).toBe('noRecord');
  });

  it('reports a best with no archive link instead of guessing', async () => {
    // This is the schema-v1 case. The archive index carries only `drillId`, so
    // there is no way to tell which file belonged to this key and hand, and a
    // ghost of the wrong key is worse than none.
    stubArchive(() => Promise.resolve(sampleBytes()));
    expect((await loadPersonalBestGhost(profileWithBest(null), CELL)).reason).toBe('noArchiveLink');
  });

  it('never reads the archive when there is no link', async () => {
    const read = vi.fn(() => Promise.resolve(sampleBytes()));
    stubArchive(read);

    await loadPersonalBestGhost(profileWithBest(null), CELL);
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps records for different cells independent', async () => {
    stubArchive(() => Promise.resolve(sampleBytes()));
    const profile = profileWithBest(FILE);

    expect((await loadPersonalBestGhost(profile, 'scaleRunner:7:left')).reason).toBe('noRecord');
  });
});

describe('describeGhostUnavailable', () => {
  const reasons: GhostUnavailableReason[] = [
    'noRecord',
    'noArchiveLink',
    'noBridge',
    'fileMissing',
    'unreadable',
    'empty',
    'error',
  ];

  it('has a sentence for every reason', () => {
    for (const reason of reasons) {
      expect(describeGhostUnavailable(reason).length).toBeGreaterThan(10);
    }
  });

  it('never shames the player or calls anything wrong', () => {
    // Copy rule: encouraging, specific, challenge-framed. Losing to your own
    // ghost — or not having one — must never read as failure.
    for (const reason of reasons) {
      expect(describeGhostUnavailable(reason)).not.toMatch(/wrong|fail|error|bad|sorry/i);
    }
  });

  it('never mentions staff notation', () => {
    for (const reason of reasons) {
      expect(describeGhostUnavailable(reason)).not.toMatch(/stave|staff|clef/i);
    }
  });
});

describe('placeGhostOnTimeline', () => {
  const attempt = toGhostNotes([
    noteOn(60, 2000),
    noteOff(60, 2200),
    noteOn(62, 2500),
    noteOff(62, 2700),
  ]);

  it('aligns the ghost\'s first note with the drill\'s first note', () => {
    // The count-off length is a setting, so time zero is not a shared origin.
    const placed = placeGhostOnTimeline(attempt, 1000);
    expect(placed.notes.map((n) => n.timeMs)).toEqual([1000, 1500]);
  });

  it('does not rescale the ghost to a different tempo', () => {
    // A ghost is a record of a real performance. Stretching it would invent
    // timings the player never played.
    const placed = placeGhostOnTimeline(attempt, 0);
    const gap = (placed.notes[1]?.timeMs ?? 0) - (placed.notes[0]?.timeMs ?? 0);
    expect(gap).toBe(500);
  });

  it('leaves an empty ghost alone', () => {
    const empty = toGhostNotes([]);
    expect(placeGhostOnTimeline(empty, 2000).notes).toEqual([]);
  });
});
