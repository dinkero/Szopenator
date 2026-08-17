/**
 * Ghost playback scheduling.
 *
 * Driven with a fake audio clock and a fake timer, so the whole scheduler is
 * tested without Web Audio and without waiting on real milliseconds. The voice
 * is a recording stub, which is the point of `GhostVoice` being an interface:
 * the sampler that replaces the synth later will be tested against the same
 * contract.
 */

import { describe, expect, it, vi } from 'vitest';
import { noteOff, noteOn } from '../core/scoring/events';
import { toGhostNotes } from '../core/ghost/ghost';
import type { AudioEngine } from './AudioEngine';
import { GhostPlayer, SCHEDULE_AHEAD_MS, SCHEDULE_TICK_MS } from './GhostPlayer';
import type { GhostVoice } from './GhostVoice';

interface PlayedNote {
  note: number;
  velocity: number;
  atTime: number;
  durationS: number;
}

/** Records what it was asked to sound, and nothing else. */
class StubVoice implements GhostVoice {
  readonly played: PlayedNote[] = [];
  initCount = 0;
  releaseAllCount = 0;
  disposed = false;
  volume = 1;

  init(): void {
    this.initCount += 1;
  }

  play(note: number, velocity: number, atTime: number, durationS: number): void {
    this.played.push({ note, velocity, atTime, durationS });
  }

  releaseAll(): void {
    this.releaseAllCount += 1;
  }

  setVolume(level: number): void {
    this.volume = level;
  }

  dispose(): void {
    this.disposed = true;
  }
}

/** A hand-cranked audio clock and interval timer. */
function makeHarness(options: { started?: boolean } = {}): {
  engine: AudioEngine;
  voice: StubVoice;
  player: GhostPlayer;
  advance: (ms: number) => void;
  nowS: () => number;
} {
  let nowS = 100;
  let handler: (() => void) | null = null;

  const engine = {
    isStarted: () => options.started ?? true,
    now: () => nowS,
  } as unknown as AudioEngine;

  const voice = new StubVoice();
  const player = new GhostPlayer(engine, voice, {
    setInterval: (fn) => {
      handler = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    },
    clearInterval: () => {
      handler = null;
    },
  });

  /** Advances the clock in scheduler-tick steps, firing the timer as it goes. */
  const advance = (ms: number): void => {
    let remaining = ms;
    while (remaining > 0) {
      const step = Math.min(SCHEDULE_TICK_MS, remaining);
      nowS += step / 1000;
      remaining -= step;
      handler?.();
    }
  };

  return { engine, voice, player, advance, nowS: () => nowS };
}

/** A one-octave scale, one note every 250 ms, starting at 1000 ms. */
function scaleGhost(): ReturnType<typeof toGhostNotes> {
  const events = [];
  for (let i = 0; i < 8; i += 1) {
    events.push(noteOn(60 + i, 1000 + i * 250, 70 + i));
    events.push(noteOff(60 + i, 1000 + i * 250 + 200));
  }
  return toGhostNotes(events);
}

describe('GhostPlayer.start', () => {
  it('refuses to start when audio has not been started', () => {
    // Tone builds its context lazily; scheduling before a user gesture would
    // create one outside that gesture and throws where Web Audio is absent.
    const { player, voice } = makeHarness({ started: false });

    expect(player.start(scaleGhost())).toBe(false);
    expect(player.isPlaying()).toBe(false);
    expect(voice.played).toEqual([]);
  });

  it('refuses to start an empty ghost', () => {
    const { player } = makeHarness();
    expect(player.start(toGhostNotes([]))).toBe(false);
  });

  it('starts and reports itself playing', () => {
    const { player } = makeHarness();
    expect(player.start(scaleGhost())).toBe(true);
    expect(player.isPlaying()).toBe(true);
  });

  it('initialises the voice before scheduling anything', () => {
    const { player, voice } = makeHarness();
    player.start(scaleGhost());
    expect(voice.initCount).toBeGreaterThan(0);
  });

  it('schedules the first window immediately rather than after a tick', () => {
    // Waiting a whole tick would clip any note due in the first 60 ms.
    const { player, voice } = makeHarness();
    player.start(scaleGhost());
    expect(voice.played.length).toBeGreaterThan(0);
  });

  it('starts at the first note, skipping a recorded count-off\'s silence', () => {
    const { player, voice } = makeHarness();
    player.start(scaleGhost());
    expect(voice.played[0]?.note).toBe(60);
  });

  it('schedules every note in the future, never in the past', () => {
    // Tone throws on a note scheduled behind the clock.
    const { player, voice, advance, nowS } = makeHarness();
    player.start(scaleGhost());
    advance(3000);

    for (const played of voice.played) {
      expect(played.atTime).toBeGreaterThan(100);
    }
    expect(nowS()).toBeGreaterThan(100);
  });

  it('honours an explicit start position', () => {
    const { player, voice } = makeHarness();
    player.start(scaleGhost(), { fromMs: 1500 });

    // 1500 ms in is the third note of the scale.
    expect(voice.played[0]?.note).toBe(62);
  });

  it('stops a previous replay before starting a new one', () => {
    const { player, voice } = makeHarness();
    player.start(scaleGhost());
    player.start(scaleGhost());
    expect(voice.releaseAllCount).toBe(1);
  });
});

describe('GhostPlayer scheduling', () => {
  it('plays every note of the ghost exactly once', () => {
    const { player, voice, advance } = makeHarness();
    player.start(scaleGhost());
    advance(4000);

    expect(voice.played.map((p) => p.note)).toEqual([60, 61, 62, 63, 64, 65, 66, 67]);
  });

  it('preserves the recorded intervals between notes', () => {
    // The ghost is a record of a real performance; a scheduler that quantised it
    // would hide the very unevenness the player is comparing against.
    const { player, voice, advance } = makeHarness();
    player.start(scaleGhost());
    advance(4000);

    const gaps = voice.played
      .slice(1)
      .map((p, i) => p.atTime - (voice.played[i]?.atTime ?? 0));
    for (const gap of gaps) expect(gap).toBeCloseTo(0.25, 6);
  });

  it('preserves an uneven performance rather than smoothing it', () => {
    const ghost = toGhostNotes([
      noteOn(60, 0, 80),
      noteOff(60, 100),
      noteOn(62, 137, 80), // rushed
      noteOff(62, 237),
      noteOn(64, 500, 80), // dragged
      noteOff(64, 600),
    ]);

    const { player, voice, advance } = makeHarness();
    player.start(ghost);
    advance(1500);

    const first = voice.played[0]?.atTime ?? 0;
    expect((voice.played[1]?.atTime ?? 0) - first).toBeCloseTo(0.137, 6);
    expect((voice.played[2]?.atTime ?? 0) - first).toBeCloseTo(0.5, 6);
  });

  it('passes recorded velocity through, so an uneven touch sounds uneven', () => {
    const { player, voice, advance } = makeHarness();
    player.start(scaleGhost());
    advance(4000);

    expect(voice.played.map((p) => p.velocity)).toEqual([70, 71, 72, 73, 74, 75, 76, 77]);
  });

  it('passes note durations through in seconds', () => {
    const { player, voice, advance } = makeHarness();
    player.start(scaleGhost());
    advance(4000);

    for (const played of voice.played) expect(played.durationS).toBeCloseTo(0.2, 6);
  });

  it('never schedules a note twice across consecutive ticks', () => {
    const { player, voice, advance } = makeHarness();
    player.start(scaleGhost());
    advance(6000);

    const notes = voice.played.map((p) => p.note);
    expect(new Set(notes).size).toBe(notes.length);
  });

  it('does not schedule the whole ghost up front', () => {
    // Look-ahead scheduling, not bulk scheduling: a long attempt must not queue
    // hundreds of voices at once.
    const { player, voice } = makeHarness();
    player.start(scaleGhost());

    // Only notes within the look-ahead window are queued at start.
    const windowNotes = Math.ceil(SCHEDULE_AHEAD_MS / 250) + 1;
    expect(voice.played.length).toBeLessThanOrEqual(windowNotes);
  });

  it('handles a chord as simultaneous notes', () => {
    const ghost = toGhostNotes([noteOn(60, 0), noteOn(64, 0), noteOn(67, 0)], { endMs: 500 });
    const { player, voice, advance } = makeHarness();
    player.start(ghost);
    advance(1000);

    expect(voice.played.map((p) => p.note)).toEqual([60, 64, 67]);
    const times = voice.played.map((p) => p.atTime);
    expect(new Set(times.map((t) => t.toFixed(6))).size).toBe(1);
  });

  it('handles a long ghost without drift on the last note', () => {
    const events = [];
    for (let i = 0; i < 200; i += 1) {
      events.push(noteOn(48 + (i % 24), i * 125, 80));
      events.push(noteOff(48 + (i % 24), i * 125 + 100));
    }

    const { player, voice, advance } = makeHarness();
    player.start(toGhostNotes(events));
    advance(30_000);

    expect(voice.played).toHaveLength(200);
    const first = voice.played[0]?.atTime ?? 0;
    // Onsets are computed from the anchor, not accumulated, so the last note is
    // as accurate as the first.
    expect((voice.played[199]?.atTime ?? 0) - first).toBeCloseTo(199 * 0.125, 6);
  });
});

describe('GhostPlayer.positionMs', () => {
  it('is zero when nothing is playing', () => {
    const { player } = makeHarness();
    expect(player.positionMs()).toBe(0);
  });

  it('advances with the audio clock', () => {
    // Derived from the audio clock rather than a counter, which is what keeps
    // the ghost blocks and the ghost sound from drifting apart.
    const { player, advance } = makeHarness();
    player.start(scaleGhost());

    const before = player.positionMs();
    advance(600);
    expect(player.positionMs() - before).toBeCloseTo(600, 0);
  });

  it('starts near the ghost\'s first note', () => {
    const { player } = makeHarness();
    player.start(scaleGhost());
    expect(player.positionMs()).toBeLessThanOrEqual(1000);
    expect(player.positionMs()).toBeGreaterThan(900);
  });

  it('reports the end position of the ghost', () => {
    const ghost = scaleGhost();
    const { player } = makeHarness();
    player.start(ghost);
    expect(player.endPositionMs()).toBe(ghost.durationMs);
  });
});

describe('GhostPlayer.stop', () => {
  it('stops immediately and releases sounding notes', () => {
    // Every celebration and replay is skippable, so this cuts rather than fades.
    const { player, voice, advance } = makeHarness();
    player.start(scaleGhost());
    advance(600);

    const playedBefore = voice.played.length;
    player.stop();
    advance(3000);

    expect(player.isPlaying()).toBe(false);
    expect(voice.played).toHaveLength(playedBefore);
    expect(voice.releaseAllCount).toBe(1);
  });

  it('is safe to call when nothing is playing', () => {
    const { player, voice } = makeHarness();
    expect(() => {
      player.stop();
      player.stop();
    }).not.toThrow();
    expect(voice.releaseAllCount).toBe(0);
  });

  it('does not fire the completion callback when stopped early', () => {
    const onEnded = vi.fn();
    const { player, advance } = makeHarness();
    player.start(scaleGhost(), { onEnded });
    advance(600);
    player.stop();
    advance(5000);

    expect(onEnded).not.toHaveBeenCalled();
  });
});

describe('GhostPlayer completion', () => {
  it('reports completion once the audio has reached the end', () => {
    const onEnded = vi.fn();
    const { player, advance } = makeHarness();
    player.start(scaleGhost(), { onEnded });
    advance(5000);

    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(player.isPlaying()).toBe(false);
  });

  it('does not report completion while notes are still sounding', () => {
    const onEnded = vi.fn();
    const { player, advance } = makeHarness();
    player.start(scaleGhost(), { onEnded });
    advance(1000);

    expect(onEnded).not.toHaveBeenCalled();
  });

  it('stops the timer once finished, so it does not tick forever', () => {
    const { player, advance } = makeHarness();
    player.start(scaleGhost());
    advance(5000);
    expect(player.isPlaying()).toBe(false);
  });

  it('works without a completion callback', () => {
    const { player, advance } = makeHarness();
    player.start(scaleGhost());
    expect(() => {
      advance(5000);
    }).not.toThrow();
  });
});

describe('GhostPlayer.dispose', () => {
  it('stops playback and disposes the voice', () => {
    const { player, voice } = makeHarness();
    player.start(scaleGhost());
    player.dispose();

    expect(player.isPlaying()).toBe(false);
    expect(voice.disposed).toBe(true);
  });

  it('is safe on a player that never started', () => {
    const { player } = makeHarness();
    expect(() => {
      player.dispose();
    }).not.toThrow();
  });
});
