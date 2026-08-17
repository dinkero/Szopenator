/**
 * Ghost replay must never be mistaken for playing.
 *
 * This is the one property of ghost replay that is a *correctness* concern
 * rather than a presentation one. The recorder subscribes to the input bus
 * unconditionally, and so does the drill's scoring handler. If a replayed
 * attempt were published to the bus, it would be archived as if the player had
 * performed it and would score the current attempt with a previous one — a bug
 * that would silently inflate personal bests and corrupt the archive.
 *
 * The `'replay'` source exists on the bus for a future feature that genuinely
 * wants events routed through it. Ghost playback is not that feature, and this
 * test pins that decision down so it cannot be undone by accident.
 */

import { describe, expect, it } from 'vitest';
import { InputBus } from '../midi/InputBus';
import { AttemptRecorder } from '../midi/recorder';
import { noteOff, noteOn } from '../core/scoring/events';
import { toGhostNotes } from '../core/ghost/ghost';
import { GhostPlayer } from '../audio/GhostPlayer';
import type { GhostVoice } from '../audio/GhostVoice';
import type { AudioEngine } from '../audio/AudioEngine';

/** Sounds nothing and records nothing but the fact that it was asked. */
class SilentVoice implements GhostVoice {
  playCount = 0;

  init(): void {
    /* nothing to build */
  }
  play(): void {
    this.playCount += 1;
  }
  releaseAll(): void {
    /* nothing sounding */
  }
  setVolume(): void {
    /* no output */
  }
  dispose(): void {
    /* nothing to free */
  }
}

function ghost(): ReturnType<typeof toGhostNotes> {
  return toGhostNotes([
    noteOn(60, 0, 90),
    noteOff(60, 200),
    noteOn(62, 250, 90),
    noteOff(62, 450),
  ]);
}

/** A fake audio clock that can be wound forward. */
function harness(): {
  player: GhostPlayer;
  voice: SilentVoice;
  advance: (ms: number) => void;
} {
  let nowS = 10;
  let handler: (() => void) | null = null;

  const engine = {
    isStarted: () => true,
    now: () => nowS,
  } as unknown as AudioEngine;

  const voice = new SilentVoice();
  const player = new GhostPlayer(engine, voice, {
    setInterval: (fn) => {
      handler = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    },
    clearInterval: () => {
      handler = null;
    },
  });

  return {
    player,
    voice,
    advance: (ms) => {
      let remaining = ms;
      while (remaining > 0) {
        const step = Math.min(60, remaining);
        nowS += step / 1000;
        remaining -= step;
        handler?.();
      }
    },
  };
}

describe('ghost playback isolation', () => {
  it('publishes nothing to the input bus', () => {
    const bus = new InputBus({ clock: () => 0 });
    const seen: unknown[] = [];
    bus.subscribe((event) => seen.push(event));

    const { player, advance } = harness();
    player.start(ghost());
    advance(2000);

    expect(seen).toEqual([]);
  });

  it('leaves the recorder empty, so a replay is never archived as an attempt', () => {
    const bus = new InputBus({ clock: () => 0 });
    const recorder = new AttemptRecorder(bus);
    recorder.start();

    const { player, advance } = harness();
    player.start(ghost());
    advance(2000);

    expect(recorder.captured()).toEqual([]);
  });

  it('does not mark any note as held on the bus', () => {
    // A ghost that lit up the keyboard diagram would be indistinguishable from
    // the player's own hands.
    const bus = new InputBus({ clock: () => 0 });

    const { player, advance } = harness();
    player.start(ghost());
    advance(2000);

    expect(bus.heldNotes()).toEqual([]);
  });

  it('still sounds the notes it was asked to', () => {
    // The negative assertions above would pass trivially if playback were
    // broken, so the positive one has to sit next to them.
    const { player, voice, advance } = harness();
    player.start(ghost());
    advance(2000);

    expect(voice.playCount).toBe(2);
  });

  it('does not disturb a real attempt recorded alongside it', () => {
    const bus = new InputBus({ clock: () => 0 });
    const recorder = new AttemptRecorder(bus);
    recorder.start();
    bus.startAttempt(0);

    const { player, advance } = harness();
    player.start(ghost());
    advance(500);

    // What the player actually plays, while the ghost is sounding.
    bus.publish(noteOn(72, 0, 100), 'virtual', 100);
    bus.publish(noteOff(72, 0), 'virtual', 300);

    advance(2000);

    const captured = recorder.captured();
    expect(captured).toHaveLength(2);
    expect(captured.every((e) => e.kind === 'noteOn' || e.kind === 'noteOff')).toBe(true);
    expect(captured.map((e) => (e.kind === 'sustain' ? -1 : e.note))).toEqual([72, 72]);
  });
});
