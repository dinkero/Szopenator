/**
 * @vitest-environment jsdom
 */

/**
 * Tests for the piano voice's degradation behaviour.
 *
 * jsdom has no Web Audio, which is exactly the environment that matters here: an
 * absent sample set and an absent AudioContext must both be soft, silent
 * degradations. If this class can throw, it takes the whole settings screen and
 * every app-voiced drill down with it.
 *
 * The sampled path itself cannot be tested here — there are no samples in this
 * repository and no audio context to decode them into — so what is asserted is
 * the contract that holds regardless: nothing throws, nothing blocks, and nothing
 * claims to be a sampled grand when it is not.
 */

import { describe, expect, it } from 'vitest';
import { AudioEngine } from './AudioEngine';
import { SamplerBank } from './SamplerBank';
import { defaultManifest } from './samplePack';

function bank(): SamplerBank {
  // A real engine, deliberately never started: `start()` needs a user gesture and
  // an AudioContext, and neither exists in jsdom.
  return new SamplerBank({ engine: new AudioEngine() });
}

describe('SamplerBank with no Web Audio', () => {
  it('constructs without touching the audio context', () => {
    // Tone creates its global context on first use, so merely building the bank
    // must not reach for a node.
    expect(() => bank()).not.toThrow();
  });

  it('starts idle and not ready', () => {
    const sampler = bank();
    expect(sampler.voiceSource()).toBe('idle');
    expect(sampler.isReady()).toBe(false);
  });

  it('resolves load() to idle rather than throwing', async () => {
    // No context to load into is not an error: the caller may simply not have
    // started audio yet.
    await expect(bank().load()).resolves.toBe('idle');
  });

  it('never rejects from load()', async () => {
    const sampler = bank();
    await expect(sampler.load()).resolves.toBeDefined();
    await expect(sampler.load()).resolves.toBeDefined();
  });

  it('swallows every playback call silently', () => {
    const sampler = bank();
    expect(() => {
      sampler.attack(60, 90);
      sampler.releaseNote(60);
      sampler.playNote(64);
      sampler.playChord([60, 64, 67]);
      sampler.playSequence([{ note: 60, timeMs: 0 }]);
      sampler.releaseAll();
      sampler.setVolume(0.5);
    }).not.toThrow();
  });

  it('ignores a release for a note that never sounded', () => {
    expect(() => {
      bank().releaseNote(60);
    }).not.toThrow();
  });

  it('ignores an empty chord', () => {
    expect(() => {
      bank().playChord([]);
    }).not.toThrow();
  });

  it('preload() does not block or throw', () => {
    expect(() => {
      bank().preload();
    }).not.toThrow();
  });

  it('reports no pack assessment before a load has run', () => {
    expect(bank().packAssessment()).toBeNull();
  });

  it('publishes the current source to a new subscriber immediately', () => {
    const sampler = bank();
    const seen: string[] = [];
    sampler.subscribe((source) => seen.push(source));
    // The settings screen needs a value on first paint, not on first change.
    expect(seen).toEqual(['idle']);
  });

  it('stops notifying after unsubscribe', () => {
    const sampler = bank();
    const seen: string[] = [];
    const off = sampler.subscribe((source) => seen.push(source));
    off();
    sampler.dispose();
    expect(seen).toEqual(['idle']);
  });

  it('disposes cleanly when audio never started', () => {
    // This is the crash-on-teardown case that App.test.tsx exists to catch.
    const sampler = bank();
    expect(() => {
      sampler.dispose();
    }).not.toThrow();
  });

  it('tolerates being disposed twice', () => {
    const sampler = bank();
    sampler.dispose();
    expect(() => {
      sampler.dispose();
    }).not.toThrow();
  });

  it('is inert after disposal', () => {
    const sampler = bank();
    sampler.dispose();
    expect(() => {
      sampler.attack(60);
      sampler.releaseAll();
    }).not.toThrow();
    expect(sampler.isReady()).toBe(false);
  });

  it('accepts a custom manifest', () => {
    const sampler = new SamplerBank({
      engine: new AudioEngine(),
      manifest: defaultManifest({ noteNames: ['C4'], extension: 'wav' }),
    });
    expect(sampler.voiceSource()).toBe('idle');
  });

  it('never reports the sampled voice without samples', async () => {
    // The honesty rule: with nothing loaded, nothing may claim to be sampled.
    const sampler = bank();
    await sampler.load();
    expect(sampler.voiceSource()).not.toBe('sampled');
  });
});
