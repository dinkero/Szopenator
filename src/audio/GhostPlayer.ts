/**
 * Scheduler for ghost replay.
 *
 * Walks a `GhostAttempt` in look-ahead windows and hands each note to a
 * `GhostVoice` at a precise audio-clock time. The pattern is the standard
 * web-audio one: a coarse timer wakes up periodically and schedules everything
 * due in the next slice, so playback is sample-accurate even though the timer
 * that drives it is not.
 *
 * **Replayed notes never touch the input bus.** The bus is the funnel for things
 * the *player* did: the recorder subscribes to it unconditionally, and so does
 * the drill's scoring handler. Publishing a ghost there would archive a replay
 * as if it had been performed and let a previous attempt score the current one.
 * The `'replay'` source exists on the bus for a future feature that genuinely
 * wants events routed through it; this is not that feature, and using it here
 * would be a correctness bug with no upside.
 *
 * Every celebration and replay in the game is skippable, so `stop()` is
 * immediate: it cancels pending scheduling and releases sounding notes rather
 * than letting the tail finish.
 */

import type { GhostAttempt, GhostNote } from '../core/ghost/ghost';
import { ghostOnsetsInWindow } from '../core/ghost/ghost';
import type { AudioEngine } from './AudioEngine';
import type { GhostVoice } from './GhostVoice';

/**
 * How far ahead each wake-up schedules, in milliseconds.
 *
 * Comfortably longer than the tick interval, so a late timer still finds its
 * notes already queued rather than dropping them.
 */
export const SCHEDULE_AHEAD_MS = 200;

/** How often the scheduler wakes up, in milliseconds. */
export const SCHEDULE_TICK_MS = 60;

export interface GhostPlaybackOptions {
  /**
   * Position within the ghost to begin at, in ghost-timeline milliseconds.
   * Defaults to the first note, so a ghost recorded with a count-off does not
   * open with a bar of silence.
   */
  readonly fromMs?: number;
  readonly onEnded?: () => void;
}

type Timer = ReturnType<typeof setInterval>;

/**
 * Injectable timer, so tests can drive scheduling deterministically instead of
 * waiting on real milliseconds.
 */
export interface GhostPlayerDeps {
  readonly setInterval: (handler: () => void, ms: number) => Timer;
  readonly clearInterval: (timer: Timer) => void;
}

const DEFAULT_DEPS: GhostPlayerDeps = {
  setInterval: (handler, ms) => setInterval(handler, ms),
  clearInterval: (timer) => {
    clearInterval(timer);
  },
};

export class GhostPlayer {
  private readonly engine: AudioEngine;
  private readonly voice: GhostVoice;
  private readonly deps: GhostPlayerDeps;

  private attempt: GhostAttempt | null = null;
  private timer: Timer | null = null;

  /** Audio-context time, in seconds, of ghost-timeline position `originMs`. */
  private anchorS = 0;
  private originMs = 0;

  /** Ghost-timeline position already scheduled up to, in milliseconds. */
  private scheduledToMs = 0;
  private endMs = 0;

  private onEnded: (() => void) | null = null;

  constructor(engine: AudioEngine, voice: GhostVoice, deps: GhostPlayerDeps = DEFAULT_DEPS) {
    this.engine = engine;
    this.voice = voice;
    this.deps = deps;
  }

  isPlaying(): boolean {
    return this.timer !== null;
  }

  /**
   * Starts replaying a ghost.
   *
   * Returns `false` when audio is not running — which is the normal state before
   * the player has clicked anything, and the permanent state in a test or a
   * renderer with no Web Audio. Callers await `AudioEngine.start()` inside the
   * click that triggers a replay, exactly as the drill does.
   */
  start(attempt: GhostAttempt, options: GhostPlaybackOptions = {}): boolean {
    this.stop();
    if (!this.engine.isStarted()) return false;
    if (attempt.notes.length === 0) return false;

    this.voice.init();

    // Default to the first note so a ghost carrying a count-off's worth of
    // silence starts where the music does.
    const from = options.fromMs ?? attempt.firstNoteMs ?? 0;

    this.attempt = attempt;
    this.originMs = from;
    this.scheduledToMs = from;
    this.endMs = attempt.durationMs;
    this.onEnded = options.onEnded ?? null;

    // A small offset so the very first window is scheduled in the future rather
    // than in the past, which Tone rejects.
    this.anchorS = this.engine.now() + 0.06;

    // Schedule the first window immediately: waiting a whole tick would clip any
    // note due in the first 60 ms.
    this.tick();

    this.timer = this.deps.setInterval(() => {
      this.tick();
    }, SCHEDULE_TICK_MS);

    return true;
  }

  /**
   * Stops immediately, releasing anything sounding.
   *
   * Celebrations and replays are always skippable, so this cuts rather than
   * fades out.
   */
  stop(): void {
    if (this.timer !== null) {
      this.deps.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.attempt !== null) this.voice.releaseAll();
    this.attempt = null;
    this.onEnded = null;
  }

  /**
   * Current position within the ghost timeline, in milliseconds.
   *
   * Read every frame by the lane so the ghost blocks and the ghost sound move
   * together. Derived from the audio clock rather than a separate counter, which
   * is what keeps them from drifting apart over a long replay.
   */
  positionMs(): number {
    if (this.attempt === null) return 0;
    return this.originMs + (this.engine.now() - this.anchorS) * 1000;
  }

  /** Ghost-timeline position at which playback ends. */
  endPositionMs(): number {
    return this.endMs;
  }

  /** Schedules everything due in the next look-ahead window. */
  private tick(): void {
    const attempt = this.attempt;
    if (attempt === null) return;

    const horizonMs = this.positionMs() + SCHEDULE_AHEAD_MS;

    // Half-open window: consecutive ticks neither drop nor duplicate a note.
    for (const note of ghostOnsetsInWindow(attempt, this.scheduledToMs, horizonMs)) {
      this.scheduleNote(note);
    }

    this.scheduledToMs = Math.max(this.scheduledToMs, horizonMs);

    if (this.scheduledToMs >= this.endMs) {
      // Everything is queued. The timer's work is done, but the tail is still
      // sounding, so completion is reported once the audio actually reaches the
      // end rather than when the last note was scheduled.
      const remainingMs = this.endMs - this.positionMs();
      if (remainingMs <= 0) {
        const ended = this.onEnded;
        this.stop();
        ended?.();
      }
    }
  }

  private scheduleNote(note: GhostNote): void {
    const atS = this.anchorS + (note.timeMs - this.originMs) / 1000;
    this.voice.play(note.note, note.velocity, atS, note.durationMs / 1000);
  }

  dispose(): void {
    this.stop();
    this.voice.dispose();
  }
}
