/**
 * Tests for the sample-pack manifest logic.
 *
 * The behaviour that matters most: a repository with no samples in it — which is
 * this one — must degrade to the synth voice cleanly and say so, rather than
 * failing or pretending.
 */

import { describe, expect, it } from 'vitest';
import {
  ESSENTIAL_NOTE_NAMES,
  SAMPLED_NOTE_NAMES,
  SAMPLE_BASE_URL,
  assessPack,
  defaultManifest,
  manifestUrls,
  midiForSampleName,
  nearestSampledName,
  sampleFileName,
  sampleNameForNote,
  sampleUrl,
  voiceStatusLine,
} from './samplePack';

describe('sample naming', () => {
  it('builds a filename from a note name and extension', () => {
    expect(sampleFileName('C4', 'mp3')).toBe('C4.mp3');
  });

  it('URL-encodes the sharp in a filename', () => {
    // A bare `#` in a URL starts a fragment, so an unencoded D#4 would request
    // `D` and silently 404 for every black-note sample.
    expect(sampleUrl('D#4', 'mp3')).toBe('/piano/D%234.mp3');
  });

  it('serves from the public root so dev and packaged builds agree', () => {
    expect(SAMPLE_BASE_URL).toBe('/piano/');
    expect(sampleUrl('C4', 'mp3').startsWith('/piano/')).toBe(true);
  });

  it('honours a custom base url', () => {
    expect(sampleUrl('C4', 'ogg', '/other/')).toBe('/other/C4.ogg');
  });
});

describe('SAMPLED_NOTE_NAMES', () => {
  it('covers the full 88-key range', () => {
    const midis = SAMPLED_NOTE_NAMES.map(midiForSampleName);
    expect(Math.min(...midis.map((m) => m ?? 999))).toBe(21); // A0
    expect(Math.max(...midis.map((m) => m ?? 0))).toBe(108); // C8
  });

  it('parses every entry as a real note', () => {
    for (const name of SAMPLED_NOTE_NAMES) {
      expect(midiForSampleName(name)).not.toBeNull();
    }
  });

  it('never uses the Polish H for B natural', () => {
    // `H` would mean B-natural in the Polish convention and would corrupt the
    // filename contract as well as the theory layer.
    for (const name of SAMPLED_NOTE_NAMES) {
      expect(name).not.toMatch(/^H/);
    }
  });

  it('spaces samples no more than a minor third apart', () => {
    const midis = SAMPLED_NOTE_NAMES.map((n) => midiForSampleName(n) ?? 0).sort((a, b) => a - b);
    for (let i = 1; i < midis.length; i += 1) {
      expect((midis[i] ?? 0) - (midis[i - 1] ?? 0)).toBeLessThanOrEqual(3);
    }
  });

  it('includes every essential note', () => {
    for (const name of ESSENTIAL_NOTE_NAMES) {
      expect(SAMPLED_NOTE_NAMES).toContain(name);
    }
  });
});

describe('midiForSampleName', () => {
  it('parses middle C', () => {
    expect(midiForSampleName('C4')).toBe(60);
  });

  it('parses a sharp', () => {
    expect(midiForSampleName('D#4')).toBe(63);
  });

  it('parses the lowest piano key', () => {
    expect(midiForSampleName('A0')).toBe(21);
  });

  it('rejects a flat spelling, which packs do not use', () => {
    expect(midiForSampleName('Db4')).toBeNull();
  });

  it('rejects nonsense', () => {
    expect(midiForSampleName('')).toBeNull();
    expect(midiForSampleName('piano.mp3')).toBeNull();
    expect(midiForSampleName('H4')).toBeNull();
  });
});

describe('sampleNameForNote', () => {
  it('round-trips through midiForSampleName', () => {
    for (let note = 21; note <= 108; note += 1) {
      expect(midiForSampleName(sampleNameForNote(note))).toBe(note);
    }
  });

  it('uses sharp spelling for the filename convention', () => {
    expect(sampleNameForNote(61)).toBe('C#4');
  });
});

describe('nearestSampledName', () => {
  it('returns an exact match when one exists', () => {
    expect(nearestSampledName(60)).toBe('C4');
  });

  it('finds the nearest sample for a pitch between two', () => {
    // 61 is C#4: one semitone above C4, two below D#4.
    expect(nearestSampledName(61)).toBe('C4');
  });

  it('returns null for an empty pack', () => {
    expect(nearestSampledName(60, [])).toBeNull();
  });

  it('works with a sparse pack', () => {
    expect(nearestSampledName(65, ['C4', 'C6'])).toBe('C4');
  });
});

describe('defaultManifest', () => {
  it('asks for mp3 from the public piano directory', () => {
    const manifest = defaultManifest();
    expect(manifest.extension).toBe('mp3');
    expect(manifest.baseUrl).toBe('/piano/');
    expect(manifest.noteNames).toEqual(SAMPLED_NOTE_NAMES);
  });

  it('accepts overrides', () => {
    const manifest = defaultManifest({ extension: 'wav', noteNames: ['C4'] });
    expect(manifest.extension).toBe('wav');
    expect(manifest.noteNames).toEqual(['C4']);
  });

  it('maps to the note -> url shape a sampler wants', () => {
    const urls = manifestUrls(defaultManifest({ noteNames: ['C4', 'D#4'] }));
    expect(urls).toEqual({ 'C4': '/piano/C4.mp3', 'D#4': '/piano/D%234.mp3' });
  });
});

describe('assessPack', () => {
  const manifest = defaultManifest();

  it('refuses an empty pack and points at the README', () => {
    // This is the state of this repository: no samples at all.
    const assessment = assessPack(manifest, []);
    expect(assessment.usable).toBe(false);
    expect(assessment.present).toEqual([]);
    expect(assessment.missing).toHaveLength(manifest.noteNames.length);
    expect(assessment.explanation).toMatch(/assets\/piano\/README\.md/);
  });

  it('accepts a complete pack', () => {
    const assessment = assessPack(manifest, manifest.noteNames);
    expect(assessment.usable).toBe(true);
    expect(assessment.missing).toEqual([]);
  });

  it('accepts a pack with gaps once the essentials are present', () => {
    const loaded = [...ESSENTIAL_NOTE_NAMES, 'A3', 'A4'];
    const assessment = assessPack(manifest, loaded);
    expect(assessment.usable).toBe(true);
    expect(assessment.explanation).toMatch(/pitch-shifting/);
  });

  it('refuses a pack too sparse to sound like a piano', () => {
    // Two notes stretched across six octaves sounds worse than the synth.
    const assessment = assessPack(manifest, ['C4', 'A4']);
    expect(assessment.usable).toBe(false);
    expect(assessment.explanation).toMatch(/synth/i);
  });

  it('names the essential notes that are absent', () => {
    const assessment = assessPack(manifest, ['C4']);
    expect(assessment.explanation).toContain('C2');
  });

  it('never blames the player in its explanation', () => {
    // These strings go to the console for a developer, but the tone rules still
    // hold and none of it may leak as an error the player sees.
    for (const loaded of [[], ['C4'], ESSENTIAL_NOTE_NAMES]) {
      const assessment = assessPack(manifest, loaded);
      expect(assessment.explanation).not.toMatch(/error|failed|invalid/i);
    }
  });

  it('ignores loaded names the manifest never asked for', () => {
    const assessment = assessPack(defaultManifest({ noteNames: ['C4'] }), ['C4', 'G9']);
    expect(assessment.present).toEqual(['C4']);
    expect(assessment.missing).toEqual([]);
  });
});

describe('voiceStatusLine', () => {
  it('describes every voice source', () => {
    for (const source of ['idle', 'loading', 'sampled', 'synth'] as const) {
      expect(voiceStatusLine(source).length).toBeGreaterThan(0);
    }
  });

  it('is honest that the synth is not a sampled piano', () => {
    const line = voiceStatusLine('synth');
    expect(line).toMatch(/synthesised/i);
    // Explains rather than alarms: the player must not think something broke.
    expect(line).toMatch(/everything works/i);
    expect(line).not.toMatch(/error|missing file|failed/i);
  });

  it('does not claim samples when the synth is playing', () => {
    expect(voiceStatusLine('synth')).not.toMatch(/sampled grand piano\./i);
    expect(voiceStatusLine('sampled')).toMatch(/sampled/i);
  });
});
