/**
 * @vitest-environment jsdom
 */

/**
 * The sampler-backed ghost voice.
 *
 * The plan calls for the sampled piano to voice ghosts, and `GhostVoice` was
 * written as an interface specifically so that swap would be one substitution at
 * the call site. What has to be proved is that the swap honours the seam rather
 * than widening it, and that it degrades exactly as everything else in this layer
 * must: no samples installed, no AudioContext, nothing thrown, nothing blocking.
 *
 * jsdom has no Web Audio, and this repository ships no sample assets — see
 * `assets/piano/README.md`. That is not an awkward test environment to work
 * around; it is the *normal* state on this machine, so it is the state that
 * matters most.
 */

import { describe, expect, it, vi } from 'vitest';
import { AudioEngine } from './AudioEngine';
import { SamplerBank } from './SamplerBank';
import { SamplerGhostVoice, SynthGhostVoice, type GhostVoice } from './GhostVoice';
import { GhostPlayer } from './GhostPlayer';
import { noteOff, noteOn } from '../core/scoring/events';
import { toGhostNotes } from '../core/ghost/ghost';

/** A real bank on a real engine that is deliberately never started. */
function bank(): SamplerBank {
  return new SamplerBank({ engine: new AudioEngine() });
}

/**
 * A recording stand-in for the bank.
 *
 * Only the four methods the ghost voice uses are implemented, which is itself the
 * assertion: if this stops satisfying `SamplerGhostVoice`, the adapter has grown
 * a dependency on the bank it should not have.
 */
class RecordingBank {
  readonly notes: {
    note: number;
    durationSeconds: number;
    velocity: number;
    time: number | undefined;
  }[] = [];
  preloads = 0;
  releaseAlls = 0;
  volume = 1;
  disposed = false;

  preload(): void {
    this.preloads += 1;
  }

  playNote(note: number, durationSeconds: number, velocity: number, time?: number): void {
    this.notes.push({ note, durationSeconds, velocity, time });
  }

  releaseAll(): void {
    this.releaseAlls += 1;
  }

  setVolume(gain: number): void {
    this.volume = gain;
  }

  dispose(): void {
    this.disposed = true;
  }
}

function recordingVoice(): { voice: SamplerGhostVoice; recorded: RecordingBank } {
  const recorded = new RecordingBank();
  return { voice: new SamplerGhostVoice(recorded as unknown as SamplerBank), recorded };
}

describe('SamplerGhostVoice degrades safely', () => {
  it('constructs without touching the audio context', () => {
    // Tone builds its global context on first use, so merely constructing the
    // voice must not reach for a node.
    expect(() => new SamplerGhostVoice(bank())).not.toThrow();
  });

  it('initialises without Web Audio and without samples', () => {
    // The normal state in this repository: no AudioContext, no sample assets.
    expect(() => {
      new SamplerGhostVoice(bank()).init();
    }).not.toThrow();
  });

  it('swallows every call when nothing can sound', () => {
    const voice = new SamplerGhostVoice(bank());
    expect(() => {
      voice.init();
      voice.play(60, 90, 1.5, 0.4);
      voice.setVolume(0.6);
      voice.releaseAll();
      voice.dispose();
    }).not.toThrow();
  });

  it('does not block a replay on a sample fetch', () => {
    /*
     * `init()` must return before the samples do. `SamplerBank.preload` is
     * fire-and-forget by contract and builds its synthesised voice *before* it
     * starts fetching, so the first ghost note always has something to sound on.
     * A ghost that waited on a network round trip — one that will 404 in a fresh
     * checkout anyway — would just be silence with extra steps.
     */
    const { voice, recorded } = recordingVoice();
    voice.init();

    expect(recorded.preloads).toBe(1);
    // Nothing awaited, and a note is playable on the very next line.
    voice.play(60, 90, 1, 0.5);
    expect(recorded.notes).toHaveLength(1);
  });

  it('survives a voice that throws on a note scheduled in the past', () => {
    // Tone throws when a note is scheduled a hair behind the clock. Losing one
    // ghost note must not interrupt a replay, let alone a practice session.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const throwing = {
      preload: () => undefined,
      playNote: () => {
        throw new Error('Start time must be strictly greater than previous start time');
      },
      releaseAll: () => undefined,
      setVolume: () => undefined,
    };

    const voice = new SamplerGhostVoice(throwing as unknown as SamplerBank);
    expect(() => {
      voice.play(60, 90, 0, 0.4);
    }).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('SamplerGhostVoice passes the performance through', () => {
  it('sounds the note it was asked to, at the time it was asked to', () => {
    const { voice, recorded } = recordingVoice();
    voice.play(64, 90, 12.5, 0.3);

    expect(recorded.notes[0]?.note).toBe(64);
    // The audio-context time, unchanged: the scheduler owns timing, and a voice
    // that rounded or re-based it would drift the sound off the ghost blocks.
    expect(recorded.notes[0]?.time).toBe(12.5);
  });

  it('passes recorded velocity through, so an uneven touch sounds uneven', () => {
    // The entire point of hearing your own ghost is comparing evenness. A voice
    // that flattened velocity would erase the thing being compared.
    const { voice, recorded } = recordingVoice();
    voice.play(60, 30, 1, 0.3);
    voice.play(62, 118, 1.25, 0.3);

    expect(recorded.notes.map((n) => n.velocity)).toEqual([30, 118]);
  });

  it('passes durations through in seconds', () => {
    const { voice, recorded } = recordingVoice();
    voice.play(60, 90, 1, 0.42);
    expect(recorded.notes[0]?.durationSeconds).toBeCloseTo(0.42, 6);
  });

  it('floors an implausibly short note rather than dropping it', () => {
    // A zero-length note is inaudible in every sampler; a recorded grace note
    // should still be heard.
    const { voice, recorded } = recordingVoice();
    voice.play(60, 90, 1, 0);
    expect(recorded.notes[0]?.durationSeconds).toBeGreaterThan(0);
  });
});

describe('SamplerGhostVoice shares the piano rather than owning one', () => {
  it('never disposes the bank', () => {
    /*
     * The bank is a singleton in `game/services`, shared with app-voiced mode and
     * every demo, and `GhostPlayer.dispose()` calls straight through to the
     * voice's `dispose` on every drill-screen unmount. Disposing the bank there
     * would silence the piano for the rest of the session and force a refetch of
     * the whole sample set on the next ghost.
     */
    const { voice, recorded } = recordingVoice();
    voice.dispose();

    expect(recorded.disposed).toBe(false);
  });

  it('cuts its own tail on dispose', () => {
    // What it does own: whatever it left sounding.
    const { voice, recorded } = recordingVoice();
    voice.play(60, 90, 1, 2);
    voice.dispose();

    expect(recorded.releaseAlls).toBeGreaterThan(0);
  });

  it('stays usable after a dispose, because the bank is still alive', () => {
    // A second drill screen builds a new voice over the same bank, and it must
    // work exactly as the first one did.
    const { voice, recorded } = recordingVoice();
    voice.dispose();

    voice.init();
    voice.play(67, 90, 3, 0.4);
    expect(recorded.notes.map((n) => n.note)).toEqual([67]);
  });

  it('routes volume to the shared output', () => {
    const { voice, recorded } = recordingVoice();
    voice.setVolume(0.4);
    expect(recorded.volume).toBeCloseTo(0.4, 6);
  });

  it('clamps volume to a sane range', () => {
    const { voice, recorded } = recordingVoice();
    voice.setVolume(9);
    expect(recorded.volume).toBe(1);
    voice.setVolume(-3);
    expect(recorded.volume).toBe(0);
  });
});

describe('SamplerGhostVoice honours the existing seam', () => {
  it('satisfies the same interface the synth does', () => {
    // The seam was built so the sampler could be swapped in with no change to the
    // scheduler, the lane or the drill screen. Both voices are assignable to the
    // same type, which is what makes that true rather than aspirational.
    const voices: GhostVoice[] = [
      new SynthGhostVoice(new AudioEngine()),
      new SamplerGhostVoice(bank()),
    ];
    expect(voices).toHaveLength(2);
  });

  it('drives the unmodified scheduler', () => {
    /*
     * The proof that the swap is a substitution and not a rewrite: the real
     * `GhostPlayer`, with its real look-ahead scheduling, driving the sampler
     * voice, with a hand-cranked clock and no Web Audio anywhere.
     */
    const recorded = new RecordingBank();
    const voice = new SamplerGhostVoice(recorded as unknown as SamplerBank);

    let nowS = 100;
    // Held in a one-field box rather than a bare `let`: TypeScript narrows a
    // closure-assigned local to `null` at the point it is called, and the box
    // keeps the declared type without an assertion.
    const timer: { handler: (() => void) | null } = { handler: null };
    const engine = { isStarted: () => true, now: () => nowS } as unknown as AudioEngine;

    const player = new GhostPlayer(engine, voice, {
      setInterval: (fn) => {
        timer.handler = fn;
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: () => {
        timer.handler = null;
      },
    });

    const events = [];
    for (let i = 0; i < 6; i += 1) {
      events.push(noteOn(60 + i, i * 250, 70 + i));
      events.push(noteOff(60 + i, i * 250 + 200));
    }

    expect(player.start(toGhostNotes(events))).toBe(true);

    for (let step = 0; step < 60; step += 1) {
      nowS += 0.06;
      timer.handler?.();
    }

    expect(recorded.notes.map((n) => n.note)).toEqual([60, 61, 62, 63, 64, 65]);
    // Recorded velocities survive the whole path, scheduler included.
    expect(recorded.notes.map((n) => n.velocity)).toEqual([70, 71, 72, 73, 74, 75]);
  });

  it('warms the samples exactly once per replay, from the scheduler', () => {
    // `GhostPlayer.start` calls `init()`, which is where the preload belongs: a
    // preload on construction would fetch for a panel the player never opens.
    const recorded = new RecordingBank();
    const voice = new SamplerGhostVoice(recorded as unknown as SamplerBank);

    expect(recorded.preloads).toBe(0);
    voice.init();
    expect(recorded.preloads).toBe(1);
  });
});
